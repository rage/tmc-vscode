import * as path from "path"

import * as vscode from "vscode"

import { LocalCourseData } from "../../shared/lib"
import { AI_EXTENSIONS } from "../config/constants"
import { AiUseRefusedError } from "../errors"
import { Logger } from "../utilities"
import type AiRestriction from "./aiRestriction"
import type { AiRestrictionLapse, WorkspaceFileUnwritable } from "./aiRestriction"
import { isAiAllowed } from "./aiRestriction"
import type Dialog from "./dialog"
import type { NotificationButton } from "./dialog"
import type { WorkspaceFileProblem } from "./workspaceManager"

/** An AI extension from {@link AI_EXTENSIONS} that is enabled in this window. */
export interface EnabledAiExtension {
  id: string
  name: string
}

/**
 * The {@link AI_EXTENSIONS} this window's extension host runs, in the list's order. Blind to
 * other extension hosts, such as a remote one.
 */
export function enabledAiExtensions(): EnabledAiExtension[] {
  const enabled = new Set(vscode.extensions.all.map((extension) => extension.id.toLowerCase()))
  return Object.entries(AI_EXTENSIONS)
    .filter(([id]) => enabled.has(id.toLowerCase()))
    .map(([id, name]) => ({ id, name }))
}

/** A refusal, and what its button opens. */
interface Refusal {
  error: AiUseRefusedError
  showProblem?: () => Thenable<unknown>
}

/**
 * Decides whether an exercise may be submitted, tested or pasted: only while its course allows
 * AI, or while the AI restriction is in force and no {@link AI_EXTENSIONS} entry is enabled.
 */
export class AiUseGate {
  private _lastRefusal: Refusal | undefined

  /**
   * @param _restriction The open course workspace's; `undefined` outside one.
   * @param _appName The editor's `vscode.env.appName`.
   */
  public constructor(
    private readonly _restriction: Pick<AiRestriction, "enforce"> | undefined,
    private readonly _appName = "Visual Studio Code",
  ) {}

  /**
   * Why working on an exercise of `course` must be refused right now, or `undefined` when it
   * may go ahead. Puts back any AI setting that drifted first.
   *
   * @param exerciseUri The exercise folder, whose own settings count too.
   */
  public async refusal(
    course: LocalCourseData,
    exerciseUri: vscode.Uri,
  ): Promise<AiUseRefusedError | undefined> {
    if (isAiAllowed(course)) {
      return undefined
    }
    const editor = aiNativeEditorName(this._appName)
    if (editor) {
      const refusal = new AiUseRefusedError(
        `${editor} cannot be used for this course. Use Visual Studio Code or VSCodium.`,
      )
      this._lastRefusal = { error: refusal }
      return refusal
    }
    const lapse = this._restriction
      ? await this._restriction.enforce(exerciseUri)
      : { kind: "outsideCourseWorkspace" as const }
    const refusal = lapse ? refusalForLapse(lapse, course) : refusalForExtensions()
    this._lastRefusal = refusal
    if (refusal) {
      Logger.info("Refused to work on an exercise while AI may be on.", refusal.error.message)
    }
    return refusal?.error
  }

  /**
   * Opens where the cause of the latest refusal can be fixed.
   *
   * @returns `false` when there is no such place to open.
   */
  public async showProblem(): Promise<boolean> {
    const show = this._lastRefusal?.showProblem
    if (!show) {
      return false
    }
    await show()
    return true
  }
}

/**
 * Editors built on VS Code whose own AI no setting turns off, by the name they report as
 * `vscode.env.appName`; `undefined` for any other editor.
 */
export function aiNativeEditorName(appName: string): string | undefined {
  return AI_NATIVE_EDITORS.find((name) => appName.toLowerCase().includes(name.toLowerCase()))
}

const AI_NATIVE_EDITORS = ["Cursor", "Windsurf", "Trae", "Kiro", "Void"]

function refusalForExtensions(): Refusal | undefined {
  const [first, ...rest] = enabledAiExtensions()
  if (!first) {
    return undefined
  }
  const names = listOf([first, ...rest].map((extension) => extension.name))
  return {
    error: new AiUseRefusedError(
      `${names} must be turned off for this course. Disable ${rest.length > 0 ? "them" : "it"} ` +
        "for this workspace and try again.",
      `Show ${first.name}`,
    ),
    showProblem: () =>
      vscode.commands.executeCommand("workbench.extensions.search", `@id:${first.id}`),
  }
}

/** Tells the user that AI assistance stays on because VS Code refused the AI restriction's writes. */
export async function warnOfUnwritableWorkspaceFile(
  dialog: Pick<Dialog, "warningNotification">,
  lapse: WorkspaceFileUnwritable,
): Promise<void> {
  const { error, showProblem } = refusalForUnwritableFile(lapse)
  const buttons: NotificationButton[] =
    error.remedyLabel && showProblem ? [[error.remedyLabel, () => void showProblem()]] : []
  await dialog.warningNotification(error.message, ...buttons)
}

/** File problems fixed outside VS Code, so the refusal reveals the file. */
const HELD_FILE_SENTENCES: Partial<Record<WorkspaceFileProblem, string>> = {
  readOnly: "it is read-only. Make it writable and try again.",
  inUse:
    "another program, such as a sync app or antivirus, is using it. Close that program and try again.",
  protected: "this computer's folder protection blocks VS Code. Allow VS Code and try again.",
}

function refusalForUnwritableFile(lapse: WorkspaceFileUnwritable): Refusal {
  const fileName = path.basename(lapse.file.fsPath)
  const notUpdated = `TestMyCode could not update ${fileName}`
  const sentence = lapse.problem && HELD_FILE_SENTENCES[lapse.problem]
  if (sentence) {
    return {
      error: new AiUseRefusedError(`${notUpdated}: ${sentence}`, "Reveal File"),
      showProblem: () => vscode.commands.executeCommand("revealFileInOS", lapse.file),
    }
  }
  if (lapse.problem !== "unsaved") {
    Logger.warn(`Could not update ${lapse.file.fsPath}`, lapse.reason)
  }
  const message =
    lapse.problem === "unsaved"
      ? `${notUpdated}: save or revert your changes to it and try again.`
      : `${notUpdated}. Try again.`
  return {
    error: new AiUseRefusedError(message, `Open ${fileName}`),
    showProblem: () => vscode.window.showTextDocument(lapse.file),
  }
}

function refusalForLapse(lapse: AiRestrictionLapse, course: LocalCourseData): Refusal {
  switch (lapse.kind) {
    case "outsideCourseWorkspace":
      return {
        error: new AiUseRefusedError(
          `Open the ${LocalCourseData.getCourseTitle(course)} course workspace to run tests ` +
            "and submit its exercises.",
          "Open Course Workspace",
        ),
        showProblem: () =>
          vscode.commands.executeCommand(
            "tmc.openCourseWorkspace",
            LocalCourseData.getCourseId(course),
          ),
      }
    case "workspaceFileUnwritable":
      return refusalForUnwritableFile(lapse)
    case "settingOverridden": {
      const feature = settingFeatureName(lapse.section)
      const where =
        lapse.source.kind === "user"
          ? "Your User settings turn"
          : `${path.basename(lapse.source.folder.fsPath)}/.vscode/settings.json turns`
      return {
        error: new AiUseRefusedError(
          `${where} on ${feature}, which this course does not allow.`,
          "Fix Settings",
        ),
        showProblem: () => removeOverride(lapse),
      }
    }
  }
}

/** The setting-key prefixes of AI features, and the names their settings pages show. */
const SETTING_FEATURE_NAMES: [prefix: string, name: string][] = [
  ["editor.inlineSuggest", "inline suggestions"],
  ["chat.", "Chat"],
  ["github.copilot", "GitHub Copilot"],
  ["codeium", "Windsurf"],
  ["tabnine", "Tabnine"],
  ["continue", "Continue"],
  ["cody", "Cody"],
  ["geminicodeassist", "Gemini Code Assist"],
  ["supermaven", "Supermaven"],
  ["roo-cline", "Roo Code"],
  ["kilo-code", "Kilo Code"],
  ["augment", "Augment"],
  ["intellicode", "IntelliCode"],
  ["vsintellicode", "IntelliCode"],
  ["genieai", "Genie AI"],
  ["workbench.secondarySideBar", "the secondary side bar"],
]

/** A setting key as the feature it switches, e.g. "GitHub Copilot" for `github.copilot.enable`. */
export function settingFeatureName(section: string): string {
  return SETTING_FEATURE_NAMES.find(([prefix]) => section.startsWith(prefix))?.[1] ?? section
}

/** Removes the setting that overrides the course workspace's, opening its file if VS Code refuses. */
async function removeOverride(
  lapse: Extract<AiRestrictionLapse, { kind: "settingOverridden" }>,
): Promise<unknown> {
  const { section, languageId, source } = lapse
  const uri = source.kind === "user" ? undefined : source.folder
  const scope: vscode.ConfigurationScope | undefined =
    languageId === undefined ? uri : { ...(uri ? { uri } : {}), languageId }
  const target =
    source.kind === "user"
      ? vscode.ConfigurationTarget.Global
      : vscode.ConfigurationTarget.WorkspaceFolder
  try {
    await vscode.workspace
      .getConfiguration(undefined, scope)
      .update(section, undefined, target, languageId !== undefined)
    return undefined
  } catch (error) {
    Logger.warn(`Could not remove ${section} from the settings`, error)
    return source.kind === "user"
      ? vscode.commands.executeCommand("workbench.action.openSettingsJson")
      : vscode.window.showTextDocument(
          vscode.Uri.joinPath(source.folder, ".vscode", "settings.json"),
        )
  }
}

/** "a", "a and b", "a, b and c". */
function listOf(names: string[]): string {
  return names.length <= 1 ? names.join("") : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`
}
