import * as path from "path"

import * as _ from "lodash"
import * as vscode from "vscode"

import type { LocalCourseData } from "../../shared/lib"
import { match } from "../../shared/lib"
import { AI_OFF_SETTINGS, COURSE_LANGUAGE_IDS } from "../config/constants"
import type { UserData } from "../config/userdata"
import { isSamePath, Logger } from "../utilities"
import type WorkspaceManager from "./workspaceManager"
import type { SettingInspection, WorkspaceFileProblem } from "./workspaceManager"

/** `workspaceState` key: the {@link AI_OFF_SETTINGS} targets this extension wrote, by target key. */
const OWNED_SECTIONS_KEY = "aiOffSettingsOwned"

/** `workspaceState` key: the {@link Backoff}s, by target key. */
const BACKOFFS_KEY = "aiOffSettingsBackoffs"

/** Writes of one target a minute before it is left alone: {@link MIN_BACKOFF_MS} at first, doubling up to {@link MAX_BACKOFF_MS}. */
const MAX_WRITES_PER_MINUTE = 5
const MIN_BACKOFF_MS = 5_000
const MAX_BACKOFF_MS = 10 * 60_000

/**
 * Whether the course's teacher has explicitly allowed AI use, the only case in which its
 * workspace keeps AI assistance on. An unknown course is not allowed.
 */
export function isAiAllowed(course: LocalCourseData | undefined): boolean {
  if (!course) {
    return false
  }
  return match(
    course,
    // tmc-server has no AI policy.
    () => false,
    // Settings cannot allow AI for only some uses, so "limited" and "planning_only" stay off.
    (mooc) => mooc.aiPolicy === "full_use" || mooc.aiPolicy === "required",
  )
}

/** {@link isAiAllowed} for the open course workspace's course, looked up in `userData` if there is one. */
export function isActiveCourseAiAllowed(
  workspaceManager: Pick<WorkspaceManager, "activeCourse" | "activeCourseBackend">,
  userData: UserData | undefined,
): boolean {
  const slug = workspaceManager.activeCourse
  const backend = workspaceManager.activeCourseBackend
  const course = slug && backend ? userData?.getCourseBySlug(backend, slug) : undefined
  return isAiAllowed(course?.ok ? course.val : undefined)
}

/**
 * The top-level {@link AI_OFF_SETTINGS} a course workspace file's `settings` do not hold yet,
 * each merged with what the file stores, for writing into the file before its window opens: a
 * window opened without them shows chat until {@link AiRestriction} writes them.
 *
 * @param isDeclaredSection Whether VS Code or an installed extension declares the section.
 */
export function missingAiOffSettings(
  stored: Readonly<Record<string, unknown>>,
  isDeclaredSection: (section: string) => boolean = isDeclared,
): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(AI_OFF_SETTINGS)
      .filter(([section]) => isDeclaredSection(section))
      .map(([section, off]) => [section, merged(stored[section], off)] as const)
      .filter(([section, desired]) => !_.isEqual(stored[section], desired)),
  )
}

/**
 * Closes the secondary side bar, where chat shows in a course workspace whose window opened
 * before the AI settings reached it. VS Code offers no way to tell what the bar shows.
 */
export async function closeChatSideBar(): Promise<void> {
  try {
    await vscode.commands.executeCommand("workbench.action.closeAuxiliaryBar")
  } catch (e) {
    Logger.debug("Could not close the secondary side bar.", e)
  }
}

/** Where a student-editable setting that beats the course workspace file lives. */
export type SettingSource = { kind: "user" } | { kind: "folder"; folder: vscode.Uri }

/** Why the AI restriction is not in force in this window. */
export type AiRestrictionLapse =
  /** No course workspace is open, or its course allows AI, so nothing is turned off. */
  | { kind: "outsideCourseWorkspace" }
  /** VS Code refused to write a setting into the workspace file. */
  | {
      kind: "workspaceFileUnwritable"
      file: vscode.Uri
      problem: WorkspaceFileProblem | undefined
      /** VS Code's own reason for refusing. */
      reason: string
    }
  /** A setting the student can edit keeps a section on over the workspace file. */
  | {
      kind: "settingOverridden"
      section: string
      languageId: string | undefined
      source: SettingSource
    }

/** The {@link AiRestrictionLapse} of VS Code refusing to write the workspace file. */
export type WorkspaceFileUnwritable = Extract<
  AiRestrictionLapse,
  { kind: "workspaceFileUnwritable" }
>

type CourseWorkspaceSettings = Pick<
  WorkspaceManager,
  | "activeCourse"
  | "exerciseFolders"
  | "getStoredWorkspaceSetting"
  | "inspectSetting"
  | "mayHaveFolderSettings"
  | "onDidChangeExercises"
  | "replaceFolderSetting"
  | "replaceWorkspaceSetting"
  | "workspaceFileProblem"
  | "workspaceFileUri"
>

/** What makes {@link AiRestriction} run a pass, besides its own retries. */
export interface AiRestrictionEvents {
  onDidChangeConfiguration: vscode.Event<vscode.ConfigurationChangeEvent>
  onDidOpenTextDocument: vscode.Event<vscode.TextDocument>
  /** The course workspace file was saved or changed on disk. */
  onDidChangeWorkspaceFile: vscode.Event<unknown>
  onDidChangeExerciseFolders: vscode.Event<unknown>
  onDidChangeExtensions: vscode.Event<unknown>
}

/**
 * One place a section is written: the workspace file's top level or one of its `[languageId]`
 * blocks, or the same in an exercise folder's `.vscode/settings.json`.
 */
interface SettingTarget {
  section: string
  languageId: string | undefined
  folder?: vscode.Uri | undefined
}

function targetKey({ section, languageId, folder }: SettingTarget): string {
  const key = languageId === undefined ? section : `[${languageId}]${section}`
  // A uri's string form escapes `#`, so the last one ends the folder.
  return folder ? `${folder.toString()}#${key}` : key
}

/** Successful writes of one target, and how long it is left alone for; times are `Date.now()`. */
interface Backoff {
  writeTimes: number[]
  delayMs: number
  retryAt: number
}

/**
 * Keeps {@link AI_OFF_SETTINGS} in force in the open course workspace unless its course allows
 * AI: writes them into its `.code-workspace`, puts back a section the student or another
 * extension changes, overrides per-language user settings with `[languageId]` blocks of its own
 * and an exercise folder's own settings that turn AI back on, and removes what it wrote once the
 * course allows AI.
 */
export default class AiRestriction implements vscode.Disposable {
  private readonly _disposables: vscode.Disposable[]
  private _isDisposed = false
  private _pass: Promise<void> | undefined
  private _isPassRequested = false
  private _isForcedPassRequested = false
  private readonly _backoffs: Map<string, Backoff>
  private _retryTimer: ReturnType<typeof setTimeout> | undefined
  /** When to retry after a pass with a refused write, `0` for none; the delay doubles per refusal. */
  private _refusalRetryAt = 0
  private _refusalRetryDelayMs = MIN_BACKOFF_MS
  private readonly _writeFailures = new Map<string, string>()
  private readonly _knownLanguageIds = new Set<string>()
  /** The sections extensions declare language-overridable; `undefined` until first needed. */
  private _overridableSections: Set<string> | undefined
  private _hasLoggedWrite = false
  private _isRefusalAnnounced = false
  private readonly _workspaceFileRefused = new vscode.EventEmitter<WorkspaceFileUnwritable>()

  /**
   * Fires when a pass ends with VS Code refusing to write the workspace file, and not again
   * until a pass gets every write into it.
   */
  public readonly onDidRefuseWorkspaceFile = this._workspaceFileRefused.event

  /**
   * @param _state The workspace's own `ExtensionContext.workspaceState`. The backoff is kept
   * there too, because a write of `chat.disableAIFeatures` can restart the extension host.
   * @param isAllowed Decides for the open course at the time of each pass.
   * @param onDidChangeCourses Course data changes, which may change the decision.
   * @param events VS Code's own when omitted.
   */
  public constructor(
    private readonly _workspace: CourseWorkspaceSettings,
    private readonly _state: vscode.Memento,
    private readonly _isAllowed: () => boolean,
    onDidChangeCourses?: vscode.Event<unknown>,
    events?: AiRestrictionEvents,
  ) {
    this._backoffs = new Map(
      Object.entries(_state.get<Record<string, Backoff>>(BACKOFFS_KEY) ?? {}),
    )
    this._disposables = []
    const triggers = events ?? this._vscodeEvents()
    this._disposables.push(
      triggers.onDidChangeConfiguration((event) => {
        if (Object.keys(AI_OFF_SETTINGS).some((section) => event.affectsConfiguration(section))) {
          void this.apply()
        }
      }),
      // Also fires when the student switches a document's language mode.
      triggers.onDidOpenTextDocument((document) => {
        if (!this._knownLanguageIds.has(document.languageId)) {
          void this.apply()
        }
      }),
      // A write VS Code refused, e.g. for unsaved changes, may go through now.
      triggers.onDidChangeWorkspaceFile(() => void this.apply()),
      triggers.onDidChangeExerciseFolders(() => void this.apply()),
      triggers.onDidChangeExtensions(() => {
        this._overridableSections = undefined
        void this.apply()
      }),
    )
    if (onDidChangeCourses) {
      this._disposables.push(onDidChangeCourses(() => void this.apply()))
    }
  }

  /**
   * Writes the settings, or removes the ones this extension wrote when the course allows AI.
   * Writes only what drifted, leaves a setting that keeps flipping back alone for a while, and
   * retries refused writes later. A call during a pass runs one more pass after it. Never rejects.
   */
  public apply(): Promise<void> {
    if (this._isDisposed) {
      return Promise.resolve()
    }
    if (this._pass) {
      this._isPassRequested = true
      return this._pass
    }
    // Deferred, so `_pass` is set before the pass's first read can call back in here.
    this._pass = Promise.resolve().then(() => this._runPasses())
    return this._pass
  }

  /**
   * Writes every drifted setting now, backoff or not, then says why the restriction is still
   * not in force, or `undefined` when it is.
   *
   * @param resource An exercise folder, whose own settings are then checked too.
   */
  public async enforce(resource?: vscode.Uri): Promise<AiRestrictionLapse | undefined> {
    this._isForcedPassRequested = true
    await this.apply()
    return this._lapse(resource)
  }

  /**
   * Takes top-level sections as this extension's own, to remove once the course allows AI:
   * those another window wrote into the workspace file before opening it.
   */
  public async adopt(sections: readonly string[]): Promise<void> {
    if (sections.length > 0) {
      await this._state.update(OWNED_SECTIONS_KEY, _.union(this._ownedTargets(), sections))
    }
  }

  public dispose(): void {
    this._isDisposed = true
    clearTimeout(this._retryTimer)
    this._disposables.forEach((x) => x.dispose())
    this._workspaceFileRefused.dispose()
  }

  private async _runPasses(): Promise<void> {
    try {
      do {
        const isForced = this._isForcedPassRequested
        this._isPassRequested = false
        this._isForcedPassRequested = false
        await this._applyOnce(isForced)
      } while (this._isPassRequested && !this._isDisposed)
    } catch (e) {
      Logger.error("Failed to apply the course's AI settings.", e)
    } finally {
      this._pass = undefined
    }
  }

  private async _applyOnce(isForced: boolean): Promise<void> {
    if (!this._workspace.activeCourse) {
      return
    }
    let wasRefused: boolean
    if (this._isAllowed()) {
      this._writeFailures.clear()
      wasRefused = await this._removeOwnedSettings()
    } else {
      wasRefused = await this._writeSettings(isForced)
    }
    await this._announceRefusal(isForced)
    if (wasRefused) {
      this._refusalRetryAt = Date.now() + this._refusalRetryDelayMs
      this._refusalRetryDelayMs = Math.min(this._refusalRetryDelayMs * 2, MAX_BACKOFF_MS)
    } else {
      this._refusalRetryAt = 0
      this._refusalRetryDelayMs = MIN_BACKOFF_MS
    }
    this._scheduleRetry()
  }

  /** @param isForced A forced pass's caller reports the refusal itself. */
  private async _announceRefusal(isForced: boolean): Promise<void> {
    if (this._writeFailures.size === 0) {
      this._isRefusalAnnounced = false
      return
    }
    if (this._isRefusalAnnounced || this._isDisposed) {
      return
    }
    if (isForced) {
      this._isRefusalAnnounced = true
      return
    }
    const lapse = await this._lapse(undefined)
    if (lapse?.kind === "workspaceFileUnwritable") {
      this._isRefusalAnnounced = true
      this._workspaceFileRefused.fire(lapse)
    }
  }

  /** @returns Whether VS Code refused a write. */
  private async _writeSettings(isForced: boolean): Promise<boolean> {
    const declared = Object.keys(AI_OFF_SETTINGS).filter((section) => isDeclared(section))
    // Last: turning it on restarts the extension host, which would cut off any write still to come.
    const [restarting, others] = _.partition(declared, (s) => s === "chat.disableAIFeatures")
    const folders = await this._foldersWithOwnSettings()
    const written: SettingTarget[] = []
    let wasRefused = false
    const write = async (target: SettingTarget): Promise<void> => {
      const outcome = await this._writeIfDrifted(target, isForced)
      if (outcome === "written") {
        written.push(target)
      } else if (outcome === "refused") {
        wasRefused = true
      }
    }
    for (const section of others) {
      await write({ section, languageId: undefined })
    }
    const overridable = others.filter((section) => this._isLanguageOverridable(section))
    const languageIds = this._languageIds(overridable, folders)
    // A language block is needed only where a language override beats a top level that holds;
    // one written for a refused or backed-off top level adds a block for every course language.
    const heldAtTopLevel = overridable.filter(
      (section) => this._desiredValue({ section, languageId: undefined }) === undefined,
    )
    for (const section of heldAtTopLevel) {
      for (const languageId of languageIds) {
        await write({ section, languageId })
      }
    }
    for (const folder of folders) {
      for (const section of others) {
        await write({ section, languageId: undefined, folder })
      }
      for (const section of overridable) {
        for (const languageId of languageIds) {
          await write({ section, languageId, folder })
        }
      }
    }
    for (const section of restarting) {
      await write({ section, languageId: undefined })
      for (const folder of folders) {
        await write({ section, languageId: undefined, folder })
      }
    }

    if (written.length > 0) {
      const summary = `Turned AI assistance off in the course workspace through ${written.length} settings.`
      if (this._hasLoggedWrite) {
        Logger.debug(
          summary,
          written.map((target) => targetKey(target)),
        )
      } else {
        this._hasLoggedWrite = true
        Logger.info(summary)
      }
    }
    return wasRefused
  }

  private async _writeIfDrifted(
    target: SettingTarget,
    isForced: boolean,
  ): Promise<"held" | "backedOff" | "written" | "refused"> {
    const key = targetKey(target)
    const desired = this._desiredValue(target)
    // Only the workspace file's: a refused folder write shows as that folder overriding it.
    const failures = target.folder ? undefined : this._writeFailures
    if (desired === undefined) {
      failures?.delete(key)
      return "held"
    }
    if ((!isForced && !(await this._mayWrite(key))) || this._isDisposed) {
      return "backedOff"
    }
    // Claimed and counted before writing: the last section can restart the extension host mid-pass.
    await this._state.update(OWNED_SECTIONS_KEY, _.union(this._ownedTargets(), [key]))
    const writeTime = await this._recordWrite(key)
    try {
      await this._replaceSetting(target, desired)
      failures?.delete(key)
    } catch (e) {
      Logger.warn(`Could not write ${key} to turn off AI assistance.`, e)
      failures?.set(key, e instanceof Error ? e.message : String(e))
      await this._forgetWrite(key, writeTime)
      return "refused"
    }
    return "written"
  }

  /**
   * What `target` must be written as, or `undefined` when it already holds. A folder is written
   * only where its own value turns AI back on, so a folder that sets nothing gets no file.
   */
  private _desiredValue(target: SettingTarget): unknown {
    const { section, languageId, folder } = target
    const value = AI_OFF_SETTINGS[section]
    if (folder) {
      const stored = this._storedValue(target)
      return stored === undefined || holds(stored, value) ? undefined : merged(stored, value)
    }
    if (languageId !== undefined) {
      const effective = this._workspace.inspectSetting(section, languageId)?.effectiveValue
      return holds(effective, value) ? undefined : value
    }
    const stored = this._workspace.getStoredWorkspaceSetting(section)
    const desired = merged(stored, value)
    return _.isEqual(stored, desired) ? undefined : desired
  }

  /** What the file `target` names stores for it, never another scope's value. */
  private _storedValue({ section, languageId, folder }: SettingTarget): unknown {
    if (!folder) {
      return this._workspace.getStoredWorkspaceSetting(section, languageId)
    }
    const inspection = this._workspace.inspectSetting(section, languageId, folder)
    return languageId === undefined
      ? inspection?.workspaceFolderValue
      : inspection?.workspaceFolderLanguageValue
  }

  private async _replaceSetting(target: SettingTarget, value: unknown): Promise<void> {
    const { section, languageId, folder } = target
    await (folder
      ? this._workspace.replaceFolderSetting(folder, section, value, languageId)
      : this._workspace.replaceWorkspaceSetting(section, value, languageId))
  }

  /**
   * The exercise folders that may have settings of their own, the only ones that can turn AI back
   * on: inspecting every section of a hundred open folders takes seconds.
   */
  private async _foldersWithOwnSettings(): Promise<vscode.Uri[]> {
    const folders = this._workspace.exerciseFolders()
    const mayHaveSettings = await Promise.all(
      folders.map((folder) => this._workspace.mayHaveFolderSettings(folder)),
    )
    return folders.filter((_folder, index) => mayHaveSettings[index])
  }

  /**
   * The course languages, the languages of the open documents, and every language something
   * overrides one of `sections` for: a language override at any scope beats the top level.
   */
  private _languageIds(sections: string[], folders: vscode.Uri[] = []): string[] {
    const languageIds = _.union(
      COURSE_LANGUAGE_IDS,
      vscode.workspace.textDocuments.map((document) => document.languageId),
      ...sections.flatMap((section) =>
        [undefined, ...folders].map(
          (folder) => this._workspace.inspectSetting(section, undefined, folder)?.languageIds ?? [],
        ),
      ),
    )
    languageIds.forEach((languageId) => this._knownLanguageIds.add(languageId))
    return languageIds
  }

  private async _lapse(resource: vscode.Uri | undefined): Promise<AiRestrictionLapse | undefined> {
    if (!this._workspace.activeCourse || this._isAllowed()) {
      return { kind: "outsideCourseWorkspace" }
    }
    const file = this._workspace.workspaceFileUri
    const [failure] = this._writeFailures.values()
    if (file && failure !== undefined) {
      const problem = await this._workspace.workspaceFileProblem()
      return { kind: "workspaceFileUnwritable", file, problem, reason: failure }
    }

    const declared = Object.keys(AI_OFF_SETTINGS).filter((section) => isDeclared(section))
    const languageIds = this._languageIds(
      declared.filter((section) => this._isLanguageOverridable(section)),
    )
    const targets = declared.flatMap((section) => [
      { section, languageId: undefined },
      ...(this._isLanguageOverridable(section)
        ? languageIds.map((languageId) => ({ section, languageId }))
        : []),
    ])
    for (const { section, languageId } of targets) {
      const inspection = this._workspace.inspectSetting(section, languageId, resource)
      if (!inspection || holds(inspection.effectiveValue, AI_OFF_SETTINGS[section])) {
        continue
      }
      const source = overridingSource(inspection, AI_OFF_SETTINGS[section], resource)
      if (source) {
        return { kind: "settingOverridden", section, languageId, source }
      }
      // Nothing the student can edit wins: a default, or a policy.
      Logger.debug(`${section} is not off, and nothing the student set turns it on.`)
    }
    return undefined
  }

  /** @returns Whether VS Code refused a removal. */
  private async _removeOwnedSettings(): Promise<boolean> {
    const recorded = this._state.get<string[]>(OWNED_SECTIONS_KEY)
    const owned = recorded ?? this._unrecordedTargets()
    if (owned.length === 0) {
      if (recorded === undefined) {
        await this._state.update(OWNED_SECTIONS_KEY, [])
      }
      return false
    }
    // Last: turning it back on restarts the extension host, which would cut off the removals after it.
    const ordered = _.sortBy(
      owned,
      (key) => parseTargetKey(key).section === "chat.disableAIFeatures",
    )
    const kept: string[] = []
    for (const key of ordered) {
      if (this._isDisposed) {
        kept.push(key)
        continue
      }
      const target = parseTargetKey(key)
      const stored = this._storedValue(target)
      const remaining = withoutOwnValue(stored, AI_OFF_SETTINGS[target.section])
      if (_.isEqual(remaining, stored)) {
        continue
      }
      try {
        await this._replaceSetting(target, remaining)
      } catch (e) {
        Logger.warn(`Could not remove ${key} from the course workspace.`, e)
        kept.push(key)
      }
    }
    await this._state.update(OWNED_SECTIONS_KEY, kept)
    Logger.info("The course allows AI, so its workspace no longer turns AI assistance off.")
    return kept.length > 0 && !this._isDisposed
  }

  /**
   * The workspace file's top-level sections that hold {@link AI_OFF_SETTINGS}, taken as this
   * extension's own when no ownership record exists: 3.5.4 wrote them without keeping one.
   */
  private _unrecordedTargets(): string[] {
    return Object.entries(AI_OFF_SETTINGS)
      .filter(([section, off]) => {
        const stored = this._workspace.getStoredWorkspaceSetting(section)
        return stored !== undefined && holds(stored, off)
      })
      .map(([section]) => section)
  }

  /**
   * `false` while a target something keeps flipping back is left alone. Only successful writes
   * count, so each one past the first in a minute means the one before it was undone. Kept per
   * target, so one fought-over setting costs the others nothing.
   */
  private async _mayWrite(key: string): Promise<boolean> {
    const backoff = this._backoffs.get(key)
    if (!backoff) {
      return true
    }
    const now = Date.now()
    if (now < backoff.retryAt) {
      return false
    }
    backoff.writeTimes = backoff.writeTimes.filter((t) => now - t < 60_000)
    if (backoff.writeTimes.length < MAX_WRITES_PER_MINUTE) {
      return true
    }
    backoff.retryAt = now + backoff.delayMs
    Logger.warn(
      `Something keeps turning ${key} back on in the course workspace; ` +
        `turning it off again in ${backoff.delayMs / 1000} s.`,
    )
    backoff.delayMs = Math.min(backoff.delayMs * 2, MAX_BACKOFF_MS)
    backoff.writeTimes = []
    await this._saveBackoffs()
    return false
  }

  /** @returns The time recorded, for {@link _forgetWrite}. */
  private async _recordWrite(key: string): Promise<number> {
    const now = Date.now()
    const backoff = this._backoffs.get(key) ?? {
      writeTimes: [],
      delayMs: MIN_BACKOFF_MS,
      retryAt: 0,
    }
    // A minute of calm since the last backoff forgives it.
    if (now - backoff.retryAt > 60_000) {
      backoff.delayMs = MIN_BACKOFF_MS
    }
    backoff.writeTimes.push(now)
    this._backoffs.set(key, backoff)
    await this._saveBackoffs()
    return now
  }

  /** Takes back a write {@link _recordWrite} counted that VS Code then refused. */
  private async _forgetWrite(key: string, writeTime: number): Promise<void> {
    const backoff = this._backoffs.get(key)
    const index = backoff?.writeTimes.lastIndexOf(writeTime) ?? -1
    if (backoff && index >= 0) {
      backoff.writeTimes.splice(index, 1)
      await this._saveBackoffs()
    }
  }

  private async _saveBackoffs(): Promise<void> {
    await this._state.update(BACKOFFS_KEY, Object.fromEntries(this._backoffs))
  }

  /** Runs a pass when the earliest backoff or refusal retry ends, which nothing else may trigger. */
  private _scheduleRetry(): void {
    clearTimeout(this._retryTimer)
    if (this._isDisposed) {
      return
    }
    const now = Date.now()
    const retryAts = [...this._backoffs.values()]
      .map((b) => b.retryAt)
      .concat(this._refusalRetryAt)
      .filter((t) => t > now)
    if (retryAts.length > 0) {
      this._retryTimer = setTimeout(() => void this.apply(), Math.min(...retryAts) - now)
    }
  }

  private _ownedTargets(): string[] {
    return this._state.get<string[]>(OWNED_SECTIONS_KEY) ?? []
  }

  /**
   * Whether `section` may appear in a `[languageId]` block: every core editor option, and what an
   * extension declares so.
   */
  private _isLanguageOverridable(section: string): boolean {
    if (section.startsWith("editor.")) {
      return true
    }
    this._overridableSections ??= new Set(
      vscode.extensions.all.flatMap((extension) => {
        const configuration: unknown = extension.packageJSON?.contributes?.configuration
        const declarations = Array.isArray(configuration) ? configuration : [configuration]
        return declarations.flatMap((declaration) =>
          Object.entries(
            (declaration as { properties?: Record<string, { scope?: string }> } | undefined)
              ?.properties ?? {},
          )
            .filter(([, property]) => property?.scope === "language-overridable")
            .map(([name]) => name),
        )
      }),
    )
    return this._overridableSections.has(section)
  }

  private _vscodeEvents(): AiRestrictionEvents {
    const file = this._workspace.workspaceFileUri
    const watcher =
      file &&
      vscode.workspace.createFileSystemWatcher(
        new vscode.RelativePattern(
          vscode.Uri.file(path.dirname(file.fsPath)),
          path.basename(file.fsPath),
        ),
      )
    if (watcher) {
      this._disposables.push(watcher)
    }
    const onDidSaveWorkspaceFile: vscode.Event<unknown> = (listener) =>
      vscode.workspace.onDidSaveTextDocument((document) => {
        if (file && isSamePath(document.uri.fsPath, file.fsPath)) {
          listener(document)
        }
      })
    return {
      onDidChangeConfiguration: vscode.workspace.onDidChangeConfiguration,
      onDidOpenTextDocument: vscode.workspace.onDidOpenTextDocument,
      onDidChangeWorkspaceFile: anyEvent(
        onDidSaveWorkspaceFile,
        ...(watcher ? [watcher.onDidChange, watcher.onDidCreate] : []),
      ),
      onDidChangeExerciseFolders: anyEvent(
        vscode.workspace.onDidChangeWorkspaceFolders,
        this._workspace.onDidChangeExercises,
      ),
      onDidChangeExtensions: vscode.extensions.onDidChange,
    }
  }
}

function anyEvent(...events: vscode.Event<unknown>[]): vscode.Event<unknown> {
  return (listener) => vscode.Disposable.from(...events.map((event) => event(listener)))
}

function parseTargetKey(key: string): SettingTarget {
  const folderEnd = key.lastIndexOf("#")
  const folder = folderEnd >= 0 ? vscode.Uri.parse(key.slice(0, folderEnd)) : undefined
  const fileKey = key.slice(folderEnd + 1)
  const language = /^\[([^\]]+)\](.+)$/.exec(fileKey)
  return language
    ? { section: language[2] as string, languageId: language[1], folder }
    : { section: fileKey, languageId: undefined, folder }
}

/** `off` written over `stored`; a per-language map keeps the entries `off` does not name. */
function merged(stored: unknown, off: unknown): unknown {
  return _.isPlainObject(off) && _.isPlainObject(stored)
    ? { ...(stored as object), ...(off as object) }
    : off
}

function isDeclared(section: string): boolean {
  return vscode.workspace.getConfiguration().inspect(section)?.defaultValue !== undefined
}

/** Whether `effective` turns off what `off` does; a per-language map merges, so only its own entries count. */
function holds(effective: unknown, off: unknown): boolean {
  if (_.isPlainObject(off) && _.isPlainObject(effective)) {
    const entries = effective as Record<string, unknown>
    return Object.entries(off as Record<string, unknown>).every(([key, value]) =>
      _.isEqual(entries[key], value),
    )
  }
  return _.isEqual(effective, off)
}

/**
 * The student-editable scope whose value of a section beats the workspace file's, in VS Code's
 * precedence order, or `undefined` when none holds a value that turns it back on.
 */
function overridingSource(
  inspection: SettingInspection,
  off: unknown,
  resource: vscode.Uri | undefined,
): SettingSource | undefined {
  const folder = resource && vscode.workspace.getWorkspaceFolder(resource)?.uri
  const candidates: [unknown, SettingSource | undefined][] = [
    [inspection.workspaceFolderLanguageValue, folder && { kind: "folder", folder }],
    [inspection.globalLanguageValue, { kind: "user" }],
    [inspection.workspaceFolderValue, folder && { kind: "folder", folder }],
    [inspection.globalValue, { kind: "user" }],
  ]
  return candidates.find(([value]) => value !== undefined && !holds(value, off))?.[1]
}

/**
 * `stored` without what this extension wrote into it: `undefined` for its own value, the
 * student's own entries of a per-language map, and a value the student changed as it is.
 */
function withoutOwnValue(stored: unknown, own: unknown): unknown {
  if (_.isEqual(stored, own)) {
    return undefined
  }
  if (!_.isPlainObject(stored) || !_.isPlainObject(own)) {
    return stored
  }
  const ownEntries = own as Record<string, unknown>
  const remaining = _.omitBy(stored as Record<string, unknown>, (value, key) =>
    _.isEqual(value, ownEntries[key]),
  )
  return _.isEmpty(remaining) ? undefined : remaining
}
