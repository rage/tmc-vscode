import type { Result } from "ts-results"
import { Err } from "ts-results"
import * as vscode from "vscode"

import type {
  ActionKey,
  CourseIdentifier,
  ExerciseIdentifier,
  ExerciseOperation,
  FinishedAction,
  FolderOperation,
  RunningAction as RunningActionView,
} from "../../shared/lib"
import { ActionKeys, toError } from "../../shared/lib"
import type Dialog from "../api/dialog"
import type { OperationOptions } from "../api/withOperation"
import { withOperation } from "../api/withOperation"
import { BottleneckError } from "../errors"
import { Logger } from "../utilities/logger"

/** The screen that shows an action, which the status bar spinner opens. */
export type ActionScreen =
  | { kind: "courseHome"; courseId: CourseIdentifier }
  | { kind: "results"; exerciseId: ExerciseIdentifier; exerciseUri: vscode.Uri }
  | { kind: "coursesView" }
  | { kind: "testResults" }

/**
 * How the student sees an action run, besides the status bar spinner every action gets.
 *
 * - `notification`: a progress notification.
 * - `view`: the progress bar of view `viewId`.
 * - `screen`: `screen` draws it from the running actions; a notification while it is hidden.
 * - `statusBar`: the spinner alone, for an action whose result shows at once where it was asked.
 * - `background`: the spinner alone, for an action the student did not start.
 */
export type ActionFeedback =
  | { kind: "notification" }
  | { kind: "view"; viewId: string }
  | { kind: "screen"; screen: ActionScreen }
  | { kind: "statusBar" }
  | { kind: "background" }

/**
 * What a second start of a key already running does.
 *
 * - `join`: shares the running action's outcome; another key it conflicts with is waited for.
 * - `reject`: refused with a `BottleneckError` naming what runs.
 * - `queue`: waits, shown as waiting, until nothing it conflicts with runs, its own key
 *   included. A second queued start of the same key joins the one waiting.
 */
export type WhenRunning = "join" | "reject" | "queue"

/** One action, as {@link ActionRegistry.start} runs it. */
export interface ActionSpec {
  /** Its identity: every start of one key runs the same body, as a join shares its outcome. */
  key: ActionKey
  /** Further keys held from the start, released one by one through {@link ActionRun.release}. */
  holds?: readonly ActionKey[]
  /** What runs, as a phrase the status bar puts after "TestMyCode: ", e.g. "Submitting x". */
  label: string
  feedback: ActionFeedback
  whenRunning: WhenRunning
  /** What the status bar spinner opens; for `screen` feedback, that screen by default. */
  screen?: ActionScreen
  /** Running keys besides its own that make this one wait or be refused. */
  conflictsWith?: (running: ActionKey) => boolean
  /** The busy message of a refusal; by default what the running action does. */
  busyMessage?: string
  /** What runs on the exercise of an exercise key. */
  operation?: ExerciseOperation | FolderOperation
  isCancellable?: boolean
  /** The label while queued behind `blockers`, e.g. "Opening once 2 downloads finish". */
  waitingLabel?: (blockers: readonly RunningAction[]) => string
  /** What a screen reader hears once the action ended well, e.g. "Course refreshed". */
  doneLabel?: string
}

/** What a running action can tell about itself and ask of the registry. */
export interface ActionRun {
  /** Aborted when the student cancels. */
  readonly signal: AbortSignal
  /** @param fraction 0..1. */
  report: (fraction: number) => void
  relabel: (label: string) => void
  /** Releases one of the spec's `holds`; releasing one twice, or one not held, does nothing. */
  release: (key: ActionKey) => void
  /** Hides the native progress while `question`, such as a modal, waits on the student. */
  ask: <T>(question: Thenable<T>) => Promise<T>
  /** Offers Cancel from now on, or no longer, as when only part of the work can be stopped. */
  setCancellable: (isCancellable: boolean) => void
  /** What a screen reader hears once the action ends well, in place of the spec's `doneLabel`. */
  setDoneLabel: (label: string) => void
}

/** A running or waiting action, as the feedback renderers read it. */
export interface RunningAction {
  readonly key: ActionKey
  readonly holds: ReadonlySet<ActionKey>
  readonly label: string
  readonly feedback: ActionFeedback
  readonly screen: ActionScreen | undefined
  readonly operation: ExerciseOperation | FolderOperation | undefined
  readonly fraction: number | undefined
  readonly isCancellable: boolean
  /** Queued behind another action, not started yet. */
  readonly isWaiting: boolean
  /** A question waits on the student, so native progress stays out of the way. */
  readonly isAsking: boolean
}

/** What refusing to start beside an exercise operation tells the student, by that operation. */
const BUSY_MESSAGES: Record<ExerciseOperation | FolderOperation, string> = {
  downloading: "Some of these exercises are already downloading.",
  testing: "Tests are already running for this exercise.",
  submitting: "A submission for this exercise is already in progress.",
  pasting: "A submission for this exercise is already in progress.",
  resetting: "This exercise is being reset.",
  restoring: "An old submission is being restored into this exercise.",
  cleaning: "This exercise's generated files are being deleted.",
  opening: "This exercise is being opened.",
  closing: "This exercise is being closed.",
}

interface Entry {
  key: ActionKey
  holds: Set<ActionKey>
  label: string
  feedback: ActionFeedback
  screen: ActionScreen | undefined
  operation: ExerciseOperation | FolderOperation | undefined
  fraction: number | undefined
  isCancellable: boolean
  isWaiting: boolean
  doneLabel: string | undefined
  askCount: number
  readonly isAsking: boolean
  /** Order of start, which a queued action waits by: only on those started before it. */
  serial: number
  abort: AbortController
  outcome: Promise<Result<unknown, Error>>
}

/** An action's outcome, and whether this call started it or joined one already running. */
interface Started<T> {
  outcome: Promise<Result<T, Error>>
  isJoined: boolean
}

/**
 * Everything the student waits on, started or not: what runs, under which key, and how far along.
 *
 * Every user action and background job runs through here, which marks it running before any of
 * its work, applies its {@link WhenRunning} against what already runs, and feeds every renderer of
 * running work: the status bar spinner, native progress, the Courses view rows and the webviews.
 */
export class ActionRegistry {
  private readonly _running: Entry[] = []
  private readonly _changed = new vscode.EventEmitter<void>()
  private readonly _finished = new vscode.EventEmitter<FinishedAction>()
  private readonly _entriesByRun = new WeakMap<ActionRun, Entry>()
  private _serial = 0

  /** Fires whenever an action starts, ends, waits, asks, is relabelled or reports progress. */
  public readonly onDidChange = this._changed.event

  /** Fires as an action with a `doneLabel` ends well, just before its end fires `onDidChange`. */
  public readonly onDidFinish = this._finished.event

  /** The actions running or waiting, the one started last at the end. */
  public get running(): readonly RunningAction[] {
    return this._running
  }

  /** The action holding `key`, if any. */
  public holder(key: ActionKey): RunningAction | undefined {
    return this._running.find((entry) => entry.key === key || entry.holds.has(key))
  }

  public isRunning(key: ActionKey): boolean {
    return this.holder(key) !== undefined
  }

  /** The operation running on `exerciseId`'s files, if any. */
  public operationOn(exerciseId: ExerciseIdentifier): ExerciseOperation | undefined {
    return this.holder(ActionKeys.exercise(exerciseId))?.operation as ExerciseOperation | undefined
  }

  /** The open or close operation running on the exercise's folder, if any. */
  public folderOperationOn(exerciseId: ExerciseIdentifier): FolderOperation | undefined {
    return this.holder(ActionKeys.exerciseFolder(exerciseId))?.operation as
      | FolderOperation
      | undefined
  }

  /** Stops the action holding `key`, when it can be stopped. */
  public cancel(key: ActionKey): void {
    const entry = this._running.find((running) => running.key === key || running.holds.has(key))
    if (entry?.isCancellable) {
      Logger.info(`Cancelling "${entry.label}"`)
      entry.abort.abort()
    }
  }

  /** Every running action as webviews show it: one row per key held. */
  public snapshot(): RunningActionView[] {
    return this._running.flatMap((entry) =>
      [entry.key, ...entry.holds].map((key) => ({
        key,
        label: entry.label,
        isCancellable: entry.isCancellable,
        ...(entry.operation ? { operation: entry.operation } : {}),
        ...(entry.fraction === undefined ? {} : { fraction: entry.fraction }),
      })),
    )
  }

  /**
   * Runs `body` as the action `spec` describes, or joins, queues behind or refuses it as
   * `spec.whenRunning` says. The action is running before this returns.
   *
   * Resolves to `body`'s result, a throw as an `Err`, and a refusal as `Err(BottleneckError)`;
   * reports nothing. Use {@link runAction} for an action whose failure the student should hear of.
   */
  public start<T>(
    spec: ActionSpec,
    body: (run: ActionRun) => Promise<Result<T, Error>>,
  ): Promise<Result<T, Error>> {
    return this.startOrJoin(spec, body).outcome
  }

  /** {@link start}, saying whether the outcome is another call's that this one joined. */
  public startOrJoin<T>(
    spec: ActionSpec,
    body: (run: ActionRun) => Promise<Result<T, Error>>,
  ): Started<T> {
    const same = this._running.find(
      (entry) =>
        entry.key === spec.key &&
        (spec.whenRunning === "join" || (spec.whenRunning === "queue" && entry.isWaiting)),
    )
    if (same) {
      return { outcome: same.outcome as Promise<Result<T, Error>>, isJoined: true }
    }
    const blockers = this._blockersOf(spec, Number.POSITIVE_INFINITY)
    const [blocker] = blockers
    if (blocker && spec.whenRunning === "reject") {
      const message =
        spec.busyMessage ??
        (blocker.operation
          ? BUSY_MESSAGES[blocker.operation]
          : `${blocker.label} is already in progress.`)
      Logger.info(`Not started: ${spec.label}; already running: ${blocker.label}`)
      return { outcome: Promise.resolve(Err(new BottleneckError(message))), isJoined: false }
    }
    const entry = this._add(spec, blockers.length > 0)
    entry.outcome = this._run(entry, spec, body)
    return { outcome: entry.outcome as Promise<Result<T, Error>>, isJoined: false }
  }

  private _add(spec: ActionSpec, isWaiting: boolean): Entry {
    const entry: Entry = {
      key: spec.key,
      holds: new Set(spec.holds),
      label: spec.label,
      feedback: spec.feedback,
      screen: spec.screen ?? (spec.feedback.kind === "screen" ? spec.feedback.screen : undefined),
      operation: spec.operation,
      fraction: undefined,
      isCancellable: spec.isCancellable ?? false,
      isWaiting,
      doneLabel: spec.doneLabel,
      askCount: 0,
      get isAsking() {
        return this.askCount > 0
      },
      serial: this._serial++,
      abort: new AbortController(),
      outcome: Promise.resolve(Err(new Error("not started"))),
    }
    this._running.push(entry)
    this._changed.fire()
    return entry
  }

  private async _run<T>(
    entry: Entry,
    spec: ActionSpec,
    body: (run: ActionRun) => Promise<Result<T, Error>>,
  ): Promise<Result<T, Error>> {
    try {
      if (entry.isWaiting) {
        const isStarted = await this._waitForTurn(entry, spec)
        if (!isStarted) {
          return Err(new BottleneckError(`${spec.label} was cancelled.`))
        }
      }
      const result = await body(this._runOf(entry)).catch((e: unknown) => Err(toError(e)))
      if (result.ok && entry.doneLabel) {
        this._finished.fire({ key: entry.key, announcement: entry.doneLabel })
      }
      return result
    } finally {
      this._running.splice(this._running.indexOf(entry), 1)
      this._changed.fire()
    }
  }

  /** Waits until nothing started before `entry` blocks it; `false` if cancelled meanwhile. */
  private async _waitForTurn(entry: Entry, spec: ActionSpec): Promise<boolean> {
    const isStarted = await this._waitWhile(
      entry,
      () => this._blockersOf(spec, entry.serial),
      (blockers) => spec.waitingLabel?.(blockers) ?? `Waiting: ${spec.label}`,
    )
    entry.isWaiting = false
    entry.label = spec.label
    this._changed.fire()
    return isStarted
  }

  /**
   * Waits, from inside the running action `run`, until no other action holds a key `isBlocking`
   * accepts, with `run` labelled `waitingLabel` meanwhile and its own label back after.
   *
   * @returns `false` if the action was cancelled meanwhile.
   */
  public async waitUntilIdle(
    run: ActionRun,
    isBlocking: (key: ActionKey) => boolean,
    waitingLabel: (blockers: readonly RunningAction[]) => string,
  ): Promise<boolean> {
    const entry = this._entriesByRun.get(run)
    if (!entry) {
      return true
    }
    const label = entry.label
    const isStarted = await this._waitWhile(
      entry,
      () =>
        this._running.filter(
          (other) => other !== entry && [other.key, ...other.holds].some((key) => isBlocking(key)),
        ),
      waitingLabel,
    )
    entry.label = label
    this._changed.fire()
    return isStarted
  }

  private async _waitWhile(
    entry: Entry,
    blockersNow: () => Entry[],
    waitingLabel: (blockers: readonly RunningAction[]) => string,
  ): Promise<boolean> {
    const relabel = (blockers: readonly Entry[]): void => {
      const label = waitingLabel(blockers)
      if (blockers.length > 0 && label !== entry.label) {
        entry.label = label
        this._changed.fire()
      }
    }
    const aborted = new Promise<void>((resolve) => {
      entry.abort.signal.addEventListener("abort", () => resolve())
    })
    for (let blockers = blockersNow(); blockers.length > 0; blockers = blockersNow()) {
      relabel(blockers)
      const relabelling = this.onDidChange(() => relabel(blockersNow()))
      await Promise.race([Promise.allSettled(blockers.map(({ outcome }) => outcome)), aborted])
      relabelling.dispose()
      if (entry.abort.signal.aborted) {
        return false
      }
    }
    return true
  }

  /** The actions started before `serial` that hold a key `spec` needs or conflicts with. */
  private _blockersOf(spec: ActionSpec, serial: number): Entry[] {
    const needed = [spec.key, ...(spec.holds ?? [])]
    return this._running.filter((entry) => {
      if (entry.serial >= serial) {
        return false
      }
      const held = [entry.key, ...entry.holds]
      return held.some((key) => needed.includes(key) || spec.conflictsWith?.(key) === true)
    })
  }

  private _runOf(entry: Entry): ActionRun {
    const run: ActionRun = {
      signal: entry.abort.signal,
      report: (fraction) => {
        if (entry.fraction !== fraction) {
          entry.fraction = fraction
          this._changed.fire()
        }
      },
      relabel: (label) => {
        entry.label = label
        this._changed.fire()
      },
      release: (key) => {
        if (entry.holds.delete(key)) {
          this._changed.fire()
        }
      },
      setDoneLabel: (label) => {
        entry.doneLabel = label
      },
      setCancellable: (isCancellable) => {
        if (entry.isCancellable !== isCancellable) {
          entry.isCancellable = isCancellable
          this._changed.fire()
        }
      },
      ask: async (question) => {
        entry.askCount += 1
        this._changed.fire()
        try {
          return await question
        } finally {
          entry.askCount -= 1
          this._changed.fire()
        }
      },
    }
    this._entriesByRun.set(run, entry)
    return run
  }
}

/** The one registry every action runs through. */
export const actionRegistry = new ActionRegistry()

/** An operation on one exercise's files, refused while another runs on them. */
export function exerciseOperation(
  exerciseId: ExerciseIdentifier,
  operation: ExerciseOperation,
  label: string,
  feedback: ActionFeedback,
): ActionSpec {
  return {
    key: ActionKeys.exercise(exerciseId),
    operation,
    label,
    feedback,
    whenRunning: "reject",
  }
}

/**
 * Opening or closing exercises in their course workspace: a second one of the same exercises
 * joins it, and one of others that share some waits for it.
 */
export function folderOperation(
  exerciseIds: readonly ExerciseIdentifier[],
  operation: FolderOperation,
  label: string,
  feedback: ActionFeedback,
): ActionSpec {
  const keys = exerciseIds.map((id) => ActionKeys.exerciseFolder(id))
  const [only, ...more] = keys
  return {
    key: only !== undefined && more.length === 0 ? only : `${operation}/${keys.join(",")}`,
    holds: more.length === 0 ? [] : keys,
    operation,
    label,
    feedback,
    whenRunning: "join",
  }
}

/** The results screen of the exercise at `exerciseUri`, which shows its submits and pastes. */
export function resultsScreenOf(exercise: {
  id: ExerciseIdentifier
  uri: vscode.Uri
}): ActionScreen {
  return { kind: "results", exerciseId: exercise.id, exerciseUri: exercise.uri }
}

/** An action the student started, whose failure they hear of; see {@link runAction}. */
export interface ReportedActionSpec extends ActionSpec {
  /** How a failure or refusal is reported; see `withOperation`. */
  failure: OperationOptions
  /**
   * Offers Try Again on a timed-out failure, which runs the action again as it was asked: only
   * for a body that is safe to rerun as a second click would.
   */
  isRetryable?: boolean
  /** Like `isRetryable`, but Try Again runs this instead; for a caller whose work outlives the body. */
  retry?: () => void
}

/**
 * Runs an action the student started and reports how it failed, exactly once: a call that joins
 * a running action resolves to that action's outcome and reports nothing more.
 *
 * Starts synchronously, so call it before awaiting anything: what runs before it shows nothing.
 */
export function runAction<T>(
  dialog: Dialog,
  spec: ReportedActionSpec,
  body: (run: ActionRun) => Promise<Result<T, Error>>,
  registry: ActionRegistry = actionRegistry,
): Promise<Result<T, Error>> {
  const started = registry.startOrJoin(spec, body)
  if (started.isJoined) {
    return started.outcome
  }
  const retry =
    spec.retry ??
    (spec.isRetryable ? () => void runAction(dialog, spec, body, registry) : undefined)
  const failure: OperationOptions = retry ? { ...spec.failure, retry } : spec.failure
  return withOperation(dialog, failure, () => started.outcome)
}
