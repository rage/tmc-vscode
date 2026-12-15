import type { Result } from "ts-results"
import { Err, Ok } from "ts-results"
import * as vscode from "vscode"

import type {
  BackendKind,
  CourseIdentifier,
  ExerciseIdentifier,
  ExerciseSubmissionPanel,
  FeedbackAnswer,
  SubmissionView,
  SubmitRefusal,
  LocalCourseExercise,
} from "../../shared/lib"
import {
  backendName,
  chapterLockText,
  exerciseMaterialUrl,
  LocalCourseData,
  match,
  submitRefusalOf,
  submitRefusalSentence,
  unwrap,
} from "../../shared/lib"
import type { AuthState } from "../api/authState"
import type Langs from "../api/langs"
import type { OperationWarning, Warned } from "../api/withOperation"
import type { WorkspaceExercise } from "../api/workspaceManager"
import { displayNameOf } from "../api/workspaceManager"
import type { StoredExercise, UserData } from "../config/userdata"
import {
  BrowserOnlyExerciseError,
  ChapterLockedError,
  CourseAccessLostError,
  ExerciseLockedError,
  ChapterNotOpenError,
  NotEnrolledError,
  DeadlinePassedError,
  ExerciseNotFoundError,
  ForbiddenError,
  InvalidRequestError,
  isSubmitRefusal,
  NotFoundError,
  OutOfTriesError,
  UnexpectedResponseError,
} from "../errors"
import { exerciseSubmissionPanel } from "../panels/routes"
import type { InProgressPhase, SubmissionProgress } from "../panels/submissionView"
import {
  gradingUnavailableView,
  inProgressView,
  moocGradingView,
  submitFailedView,
  tmcResultView,
  withProgressStep,
} from "../panels/submissionView"
import { toWebviewError } from "../panels/webviewError"
import type { ActionRun } from "../ui/actionRegistry"
import { actionRegistry, exerciseOperation, resultsScreenOf } from "../ui/actionRegistry"
import { nextExerciseOf } from "../ui/exerciseStanding"
import { pointsText } from "../ui/points"
import { isSameExercise, submissionViews } from "../ui/submissionViews"
import { Logger, parseFeedbackQuestion } from "../utilities"
import type { MoocStoredStanding } from "../utilities/apiData"
import { moocStoredStanding } from "../utilities/apiData"
import { saveExerciseDocuments } from "../window/exerciseDocuments"
import { answerProofNote } from "./answerProof"
import { checkAiUse } from "./checkAiUse"
import { checkWorkspaceTrust } from "./checkWorkspaceTrust"
import { recordMoocEnrollment } from "./courseAccess"
import { fingerprintStudentFiles } from "./keptCopies"
import { pendingGradings } from "./pendingGradings"
import { refreshCourseFor } from "./refreshCourse"
import { storedExerciseInEditor, storedExerciseOf } from "./storedExercise"
import { measureSubmission, showSubmissionSize } from "./submissionSize"
import type { ReadyActionContext } from "./types"

/** What a backend answered a submission with, reduced to what the shared flow acts on. */
interface SubmissionOutcome {
  /** What the backend says about the exercise after this submission; recorded locally. */
  recorded: RecordedGrading | undefined
  view: SubmissionView
}

/**
 * A tmc submission records only a pass. A mooc one records the backend's standing and points,
 * when the CLI and host are new enough to report them; otherwise the course refresh decides.
 */
type RecordedGrading =
  | { backend: "tmc" }
  | {
      backend: "mooc"
      standing: MoocStoredStanding
      awardedPoints: number
    }

/** One submission of an exercise, and the side panel showing it. */
interface Submission {
  panel: ExerciseSubmissionPanel
  exercise: WorkspaceExercise
  exerciseId: ExerciseIdentifier
  courseId: CourseIdentifier
  availablePoints: number
  /** A mooc exercise's course material page, as the stored course last named it. */
  materialPageUrl?: string | undefined
  /** The courses.mooc.fi account submitting, when the session names one. */
  accountId?: string | undefined
}

/** Collects what a backend reports while it works on a submission, and shows it in the panel. */
class SubmissionProgressReporter {
  private _phase: InProgressPhase
  private _progress: SubmissionProgress = { steps: [] }

  public constructor(
    private readonly _panel: ExerciseSubmissionPanel,
    phase: InProgressPhase,
  ) {
    this._phase = phase
    showSubmissionView(this._panel, inProgressView(this._phase, this._progress))
  }

  /** @param fraction 0..1, or undefined where the backend's own is meaningless. */
  public report(fraction: number | undefined, message?: string): void {
    this._progress = {
      ...this._progress,
      fraction,
      steps: withProgressStep(this._progress.steps, message),
    }
    showSubmissionView(this._panel, inProgressView(this._phase, this._progress))
  }

  /** The backend has the submission; `submissionUrl` is its page there, if it has one. */
  public received(submissionUrl?: string): void {
    this._phase = "grading"
    this._progress = { ...this._progress, submissionUrl }
    showSubmissionView(this._panel, inProgressView(this._phase, this._progress))
  }
}

function showSubmissionView(panel: ExerciseSubmissionPanel, view: SubmissionView): void {
  submissionViews.update({ panel, view, shouldReopen: false })
}

const submissionFinished = new vscode.EventEmitter<CourseIdentifier>()

/** Fires with the course of each submission whose outcome is shown, graded or not. */
export const onDidFinishSubmission = submissionFinished.event

/** Sends one exercise to its backend and waits for grading, reporting to its panel and `job`. */
type ExerciseSubmitter = (
  submission: Submission,
  job: Pick<ActionRun, "relabel" | "signal" | "setCancellable">,
) => Promise<Result<SubmissionOutcome, Error>>

/** A TMC submission's feedback questions, not yet answered. */
interface PendingFeedback {
  panel: ExerciseSubmissionPanel
  answerUrl: string
  view: SubmissionView
}

// Keyed by panel id; the answer URL stays in the host so the webview cannot choose where
// answers are posted.
const pendingFeedback = new Map<number, PendingFeedback>()

/** A mooc submission whose grading the host stopped waiting for. */
interface UnfinishedGrading extends Submission {
  taskSubmissionId: string
  /** The exercise's course material page, which shows the submission's grading. */
  exercisePageUrl: string | undefined
}

// Keyed by panel id so a webview names only its own panel.
const unfinishedGradings = new Map<number, UnfinishedGrading>()

const CANCELLED_VIEW: SubmissionView = {
  ...submitFailedView({ message: "The submission was canceled." }),
  headline: "Submission canceled",
  tone: "info",
  explanation: "If it reached the server before you canceled, it is graded and shows in History.",
}

/** Drops what earlier submissions of `panel`'s exercise left pending. */
function forgetEarlierSubmissions(panel: ExerciseSubmissionPanel): void {
  for (const pending of [unfinishedGradings, pendingFeedback]) {
    for (const [id, earlier] of pending) {
      if (isSameExercise(earlier.panel, panel)) {
        pending.delete(id)
      }
    }
  }
}

function tmcSubmitter(langs: Langs, exerciseId: number): ExerciseSubmitter {
  return async (submission, job) => {
    const reporter = new SubmissionProgressReporter(submission.panel, "uploading")
    job.setCancellable(true)
    const submitted = await langs.submitTmcExerciseAndWaitForResults(
      exerciseId,
      submission.exercise.uri.fsPath,
      (fraction, message) => reporter.report(fraction, message),
      (url) => {
        reporter.received(url)
        job.relabel(gradingJobLabel(submission.exercise))
      },
      job.signal,
    )
    job.setCancellable(false)
    if (submitted.err) {
      return job.signal.aborted ? Ok({ recorded: undefined, view: CANCELLED_VIEW }) : submitted
    }
    const result = submitted.val
    const questions = result.feedback_questions
      ? parseFeedbackQuestion(result.feedback_questions)
      : []
    const view = tmcResultView(result, questions, submission.availablePoints)
    if (view.feedback && result.feedback_answer_url) {
      pendingFeedback.set(submission.panel.id, {
        panel: submission.panel,
        answerUrl: result.feedback_answer_url,
        view,
      })
    }
    const passed = result.status === "ok" && result.all_tests_passed === true
    return Ok({ recorded: passed ? { backend: "tmc" } : undefined, view })
  }
}

/** Submits, then waits for grading separately, so a student can keep waiting past the poll. */
function moocSubmitter(langs: Langs, exerciseId: string): ExerciseSubmitter {
  return async (submission, job) => {
    const reporter = new SubmissionProgressReporter(submission.panel, "uploading")
    // An upload reported as failed or cancelled may still have reached the server.
    void pendingGradings.delete(submission.exerciseId)
    job.setCancellable(true)
    const submitted = await langs.submitMoocExercise(
      exerciseId,
      submission.exercise.uri.fsPath,
      job.signal,
      (proof) => {
        const note = answerProofNote(proof)
        if (note) {
          reporter.report(undefined, note)
        }
      },
    )
    job.setCancellable(false)
    if (submitted.err) {
      return job.signal.aborted ? Ok({ recorded: undefined, view: CANCELLED_VIEW }) : submitted
    }
    const exercisePageUrl = submitted.val.exercise_page_url ?? submission.materialPageUrl
    reporter.received(exercisePageUrl)
    job.relabel(gradingJobLabel(submission.exercise))
    const grading = {
      ...submission,
      taskSubmissionId: submitted.val.task_submission_id,
      exercisePageUrl,
    }
    // VS Code may close before the grading ends.
    await rememberPending(grading)
    return Ok(await waitForMoocGrading(langs, grading, reporter))
  }
}

/**
 * Whether `error` is a refusal that waiting longer for the grading cannot change. A lost session
 * is not: the wait can go on after a new login.
 */
function isTerminalGradingFailure(error: Error): boolean {
  return (
    error instanceof NotFoundError ||
    error instanceof ExerciseNotFoundError ||
    error instanceof ForbiddenError ||
    error instanceof InvalidRequestError ||
    error instanceof UnexpectedResponseError
  )
}

async function rememberPending(grading: UnfinishedGrading): Promise<void> {
  await pendingGradings.set(grading.exerciseId, {
    taskSubmissionId: grading.taskSubmissionId,
    exercisePageUrl: grading.exercisePageUrl,
    accountId: grading.accountId,
  })
}

/** The courses.mooc.fi account `authState` is logged in as, when the session names one. */
export function moocAccountIdOf(authState: AuthState): string | undefined {
  const { session } = authState
  return session?.kind === "mooc" ? session.account?.id : undefined
}

/**
 * Offers the results screen `panel` the grading of `exercise`'s latest submission by `accountId`
 * that a reload stopped waiting for, if there is one, as a grading still in progress.
 *
 * @returns Whether there was one.
 */
export function resumePendingGrading(
  exercise: WorkspaceExercise,
  courseId: CourseIdentifier,
  availablePoints: number,
  panel: ExerciseSubmissionPanel,
  accountId: string | undefined,
): boolean {
  const pending = pendingGradings.get(exercise.id, accountId)
  if (!pending) {
    return false
  }
  unfinishedGradings.set(panel.id, {
    panel,
    exercise,
    exerciseId: exercise.id,
    courseId,
    availablePoints,
    taskSubmissionId: pending.taskSubmissionId,
    exercisePageUrl: pending.exercisePageUrl,
    accountId,
  })
  return true
}

function gradingJobLabel(exercise: WorkspaceExercise): string {
  return `Waiting for grading of ${displayNameOf(exercise)}`
}

async function waitForMoocGrading(
  langs: Langs,
  grading: UnfinishedGrading,
  reporter: SubmissionProgressReporter,
): Promise<SubmissionOutcome> {
  const { panel, taskSubmissionId } = grading
  const waited = await langs.waitForMoocGrading(taskSubmissionId, (_fraction, message) =>
    reporter.report(undefined, message),
  )
  if (waited.err) {
    Logger.error("Failed to wait for the grading of a submission", waited.val)
    // Waiting longer cannot change a refusal, only a server that did not answer.
    const isWorthWaiting = !isTerminalGradingFailure(waited.val)
    if (isWorthWaiting) {
      unfinishedGradings.set(panel.id, grading)
      await rememberPending(grading)
    } else {
      await pendingGradings.delete(grading.exerciseId)
    }
    return {
      recorded: undefined,
      view: {
        ...gradingUnavailableView(toWebviewError(waited.val)),
        canKeepWaiting: isWorthWaiting,
        submissionUrl: grading.exercisePageUrl,
      },
    }
  }
  const status = waited.val
  const progress = status.status === "grading" ? status.grading.exercise_progress : null
  const view = {
    ...moocGradingView(status, grading.availablePoints),
    submissionUrl:
      (status.status === "grading" ? status.grading.submission_page_url : null) ??
      grading.exercisePageUrl,
  }
  if (view.canKeepWaiting) {
    unfinishedGradings.set(panel.id, grading)
    await rememberPending(grading)
  } else {
    await pendingGradings.delete(grading.exerciseId)
  }
  return {
    recorded: progress?.standing
      ? {
          backend: "mooc",
          standing: moocStoredStanding(progress),
          awardedPoints: progress.score_given,
        }
      : undefined,
    view,
  }
}

/**
 * Picks the submit call for `backend`, or `undefined` when `exerciseId` is not the kind of
 * id that backend uses, which means the stored course and the exercise disagree.
 */
function submitterFor(
  langs: Langs,
  backend: BackendKind,
  exerciseId: ExerciseIdentifier,
): ExerciseSubmitter | undefined {
  return match(
    exerciseId,
    (tmc) => (backend === "tmc" ? tmcSubmitter(langs, tmc.tmcExerciseId) : undefined),
    (mooc) => (backend === "mooc" ? moocSubmitter(langs, mooc.moocExerciseId) : undefined),
  )
}

/** Records the grading locally and shows the outcome, reopening the panel if closed. */
async function showOutcome(
  actionContext: ReadyActionContext,
  submission: Submission,
  outcome: SubmissionOutcome,
): Promise<Warned> {
  const { exerciseDecorationProvider, userData } = actionContext.startup
  const warnings: OperationWarning[] = []
  const { exercise, exerciseId } = submission
  const { recorded } = outcome
  if (recorded) {
    const written =
      recorded.backend === "tmc"
        ? await userData.setExerciseAsPassed(exerciseId)
        : await userData.setMoocExerciseStanding(
            exerciseId,
            recorded.standing,
            recorded.awardedPoints,
          )
    if (written.err) {
      warnings.push({ headline: "Could not record the grading.", error: written.val })
    } else {
      exerciseDecorationProvider.updateDecorationsForExercises(exercise)
    }
  }

  submissionViews.update({
    panel: submission.panel,
    view: withNextExercise(userData, submission, outcome.view),
    shouldReopen: true,
  })
  submissionFinished.fire(submission.courseId)
  return { warnings }
}

/** `view`, saying whether the exercise is passed now and, if it is, which one comes next. */
function withNextExercise(
  userData: UserData,
  submission: Submission,
  view: SubmissionView,
): SubmissionView {
  const isExercisePassed = view.phase === "finished" && userData.getPassed(submission.exerciseId)
  const nextExercise = isExercisePassed
    ? nextExerciseOf(userData, submission.courseId, submission.exerciseId)
    : undefined
  return { ...view, isExercisePassed, ...(nextExercise ? { nextExercise } : {}) }
}

/** What {@link checkCanSubmit} found an exercise to be submitted with, for {@link submitExercise}. */
export interface SubmitReady {
  submit: ExerciseSubmitter
  course: LocalCourseData
  courseExercise: LocalCourseExercise
}

/**
 * Whether `exercise` can be submitted now, without submitting it, so a caller can ask the
 * student first. Errs as {@link submitExercise} does before its panel opens.
 */
export async function checkCanSubmit(
  actionContext: ReadyActionContext,
  exercise: WorkspaceExercise,
): Promise<Result<SubmitReady, Error>> {
  const withAccess = await storedExerciseWithAccess(actionContext, exercise)
  if (withAccess.err) {
    return withAccess
  }
  const submit = submitterFor(actionContext.startup.langs, exercise.backend, exercise.id)
  if (!submit) {
    return Err(
      new Error(
        `${displayNameOf(exercise)} does not match its course. Refresh the courses and try again.`,
      ),
    )
  }
  const stored = await storedExerciseInEditor(
    actionContext,
    exercise,
    withAccess.val,
    "submitted from VS Code",
  )
  if (stored.err) {
    return stored
  }
  const { course, exercise: courseExercise } = stored.val
  // courses.mooc.fi refuses with a typed reason itself, and stored data can be out of date.
  const refusal = course.kind === "mooc" ? undefined : submitRefusalOf(courseExercise, new Date())
  if (refusal) {
    return Err(refusalError(refusal, courseExercise))
  }
  const trusted = checkWorkspaceTrust(actionContext)
  if (trusted.err) {
    return trusted
  }
  const { aiUseGate, userData } = actionContext.startup
  let current = course
  let refused = await aiUseGate.refusal(current, exercise.uri)
  if (refused && current.kind === "mooc") {
    // The teacher may have allowed AI since the course was last fetched.
    const courseId = LocalCourseData.getCourseId(current)
    // A refresh that fails leaves the refusal as it was.
    const updated = await refreshCourseFor(actionContext, courseId)
    const fetched = userData.getCourse(courseId)
    if (updated.ok && updated.val.isUpdated && fetched.ok) {
      current = fetched.val
      refused = await aiUseGate.refusal(current, exercise.uri)
    }
  }
  if (refused) {
    return Err(refused)
  }
  return Ok({ submit, course: current, courseExercise })
}

/**
 * The exercise as stored, after refreshing its course if the backend last refused it (maybe
 * hours ago). Errs with a `CourseAccessLostError` while the refusal stands.
 */
async function storedExerciseWithAccess(
  actionContext: ReadyActionContext,
  exercise: WorkspaceExercise,
): Promise<Result<StoredExercise, Error>> {
  const stored = storedExerciseOf(actionContext, exercise)
  if (stored.err || LocalCourseData.getAccessLoss(stored.val.course) === undefined) {
    return stored
  }
  const courseId = LocalCourseData.getCourseId(stored.val.course)
  const updated = await refreshCourseFor(actionContext, courseId)
  if (updated.err) {
    Logger.warn("Failed to recheck access to the course.", updated.val)
  }
  const current = storedExerciseOf(actionContext, exercise)
  if (current.err) {
    return current
  }
  switch (LocalCourseData.getAccessLoss(current.val.course)) {
    case "forbidden":
      return Err(refusalError("courseForbidden", current.val.exercise))
    case "notFound":
      return Err(refusalError("courseNotFound", current.val.exercise))
  }
  return current
}

/**
 * Submits an exercise to the backend it belongs to and shows the grading in a side panel.
 *
 * Records what the backend says about the exercise after the grading, and fires
 * {@link onDidFinishSubmission} once the outcome is shown. A failed submission is `Ok`, as the
 * panel shows why. Errs for a failure before the panel opens: another operation in flight on
 * the exercise is a `BottleneckError`, AI assistance that may be on is an
 * `AiUseRefusedError`, and Restricted Mode is a `WorkspaceUntrustedError`. A tmc exercise the
 * stored data says the backend would refuse is the error {@link refusalError} names, and one
 * hidden until its chapter opens a `ChapterNotOpenError`; courses.mooc.fi's own refusal shows in
 * the panel. Files over the submission size limit are not sent: the size screen opens instead,
 * and the result is `Ok`.
 *
 * @param options.checked What {@link checkCanSubmit} found just before, which skips checking
 * again, AI settings included; only when no question has waited on the student since, which
 * leaves them time to change a setting.
 * @param options.run The submit action already holding the exercise, as the Submit command
 * starts it before its checks; without it the submit starts its own before checking.
 */
export async function submitExercise(
  actionContext: ReadyActionContext,
  exercise: WorkspaceExercise,
  options: { checked?: SubmitReady; run?: ActionRun } = {},
): Promise<Result<Warned, Error>> {
  Logger.info(`Submitting exercise ${exercise.exerciseSlug} to ${backendName(exercise.backend)}`)
  const submitIn = (run: ActionRun): Promise<Result<Warned, Error>> =>
    submitChecked(actionContext, exercise, options.checked, run)
  // Held only until the result is posted: the panel offers Paste from then on.
  return options.run
    ? submitIn(options.run)
    : actionRegistry.start(
        exerciseOperation(
          exercise.id,
          "submitting",
          `Checking ${displayNameOf(exercise)} before submitting`,
          { kind: "screen", screen: resultsScreenOf(exercise) },
        ),
        submitIn,
      )
}

async function submitChecked(
  actionContext: ReadyActionContext,
  exercise: WorkspaceExercise,
  checked: SubmitReady | undefined,
  run: ActionRun,
): Promise<Result<Warned, Error>> {
  const ready = checked ? Ok(checked) : await checkCanSubmit(actionContext, exercise)
  if (ready.err) {
    return ready
  }
  const { submit, course, courseExercise } = ready.val
  const exerciseId = exercise.id
  const courseId = LocalCourseData.getCourseId(course)
  run.relabel(`Submitting ${displayNameOf(exercise)}`)
  const saved = await saveExerciseDocuments(exercise)
  if (saved.err) {
    return saved
  }
  const [size, fingerprint] = await Promise.all([
    measureSubmission(actionContext, exercise),
    fingerprintStudentFiles(actionContext, exercise),
  ])
  if (size.err) {
    // The CLI checks the size again as it packs the submission.
    Logger.warn("Failed to measure the submission before sending it", size.val)
  } else if (size.val.isOverLimit) {
    Logger.info(`Not submitting ${exercise.exerciseSlug}: over the submission size limit`)
    showSubmissionSize(actionContext, exercise, true)
    return Ok({ warnings: [] })
  }
  const submission: Submission = {
    panel: exerciseSubmissionPanel(exercise, { course, exercise: courseExercise }),
    exercise,
    exerciseId,
    courseId,
    availablePoints: unwrap(courseExercise).availablePoints,
    materialPageUrl:
      courseExercise.kind === "mooc" ? exerciseMaterialUrl(courseExercise.data) : undefined,
    accountId: moocAccountIdOf(actionContext.authState),
  }
  forgetEarlierSubmissions(submission.panel)
  submissionViews.open(submission.panel)

  const outcome = await submit(submission, run)
  if (outcome.ok) {
    await actionContext.startup.keptCopies.record(exerciseId, "submission", fingerprint)
  }
  const enrollment = await recordMoocEnrollment(
    actionContext,
    courseId,
    outcome.err ? outcome.val : undefined,
  )
  if (enrollment.err) {
    Logger.warn("Failed to record the enrollment on the course.", enrollment.val)
  }
  if (outcome.err) {
    Logger.error("Exercise submission failed", outcome.val)
    const failed = submitFailedView(toWebviewError(outcome.val))
    showSubmissionView(submission.panel, failed)
    if (outcome.val instanceof ChapterLockedError && exercise.backend === "mooc") {
      // Not awaited: its course refresh must not keep the exercise busy. It replaces the one below.
      void explainChapterLock(actionContext, exercise, outcome.val, submission.panel, failed)
    } else if (isSubmitRefusal(outcome.val)) {
      // The stored data did not foresee the refusal, so it is out of date.
      submissionFinished.fire(courseId)
    }
    return Ok({ warnings: [] })
  }
  return Ok(await showOutcome(actionContext, submission, outcome.val))
}

/**
 * Replaces `failed`, a courses.mooc.fi refusal by chapter locking, with one that says why the
 * chapter is locked once a refresh of the course tells, unless the panel has moved on.
 */
async function explainChapterLock(
  actionContext: ReadyActionContext,
  exercise: WorkspaceExercise,
  error: ChapterLockedError,
  panel: ExerciseSubmissionPanel,
  failed: SubmissionView,
): Promise<void> {
  const updated = await refreshCourseFor(actionContext, exercise.courseId)
  if (updated.err) {
    Logger.warn("Failed to fetch why the chapter is locked.", updated.val)
    submissionFinished.fire(exercise.courseId)
    return
  }
  const stored = storedExerciseOf(actionContext, exercise)
  const storedExercise = stored.ok ? stored.val.exercise : undefined
  const chapter = storedExercise?.kind === "mooc" ? storedExercise.data.chapter : undefined
  if (!storedExercise || !chapter?.lock || !chapterLockText(chapter.lock)) {
    return
  }
  const refusal =
    error.langsKind === "chapter-completed-and-locked"
      ? "chapterCompletedAndLocked"
      : "chapterNotUnlockedYet"
  const explained = submitFailedView({
    message: submitRefusalSentence(refusal, storedExercise.data.name, chapter),
  })
  submissionViews.replaceLatest((latest) =>
    latest.panel.id === panel.id && latest.view === failed ? explained : undefined,
  )
}

/** The error a submission refused for `refusal` is, named after `exercise`. */
function refusalError(refusal: SubmitRefusal, exercise: LocalCourseExercise): Error {
  const { name } = exercise.data
  const chapter = exercise.kind === "mooc" ? exercise.data.chapter : undefined
  const sentence = submitRefusalSentence(refusal, name, chapter)
  switch (refusal) {
    case "browserOnly":
      return new BrowserOnlyExerciseError(
        sentence,
        exercise.kind === "mooc" ? exerciseMaterialUrl(exercise.data) : undefined,
      )
    case "chapterNotUnlockedYet":
    case "chapterCompletedAndLocked":
      return new ChapterLockedError(sentence)
    case "chapterNotOpenYet":
      return new ChapterNotOpenError(sentence)
    case "exerciseLocked":
      return new ExerciseLockedError(sentence)
    case "deadlinePassed":
      return new DeadlinePassedError(sentence)
    case "notEnrolled":
      return new NotEnrolledError(sentence)
    case "courseForbidden":
    case "courseNotFound":
      return new CourseAccessLostError(sentence)
    case "outOfTries": {
      const points = pointsText(exercise.data.awardedPoints, exercise.data.availablePoints)
      return new OutOfTriesError(
        points
          ? `You have no tries left on ${name}, so its ${points.short} points are final.`
          : sentence,
      )
    }
  }
}

/**
 * Resumes waiting for the grading of the submission in panel `panelId`, whose earlier wait
 * ended first. Fires {@link onDidFinishSubmission} like {@link submitExercise}.
 *
 * Errs when the panel shows no such submission, another operation on the exercise is in
 * flight, or AI assistance may be on.
 */
export async function keepWaitingForGrading(
  actionContext: ReadyActionContext,
  panelId: number,
): Promise<Result<Warned, Error>> {
  const grading = unfinishedGradings.get(panelId)
  if (grading === undefined) {
    return Err(new Error("This submission has no grading left to wait for."))
  }
  const spec = exerciseOperation(
    grading.exerciseId,
    "submitting",
    gradingJobLabel(grading.exercise),
    { kind: "screen", screen: resultsScreenOf(grading.exercise) },
  )
  return actionRegistry.start(spec, async () => {
    const allowed = await checkAiUse(actionContext, grading.exercise)
    if (allowed.err) {
      return allowed
    }
    unfinishedGradings.delete(panelId)
    const reporter = new SubmissionProgressReporter(grading.panel, "grading")
    const outcome = await waitForMoocGrading(actionContext.startup.langs, grading, reporter)
    return Ok(await showOutcome(actionContext, grading, outcome))
  })
}

/**
 * Sends a student's answers to the feedback questions of the TMC submission panel `panelId`
 * shows, then shows that panel its feedback as sent.
 *
 * Each submission's questions are answered once; a failed send can be retried. The caller keeps a
 * second send from starting while one runs.
 */
export async function sendSubmissionFeedback(
  actionContext: ReadyActionContext,
  panelId: number,
  answers: readonly FeedbackAnswer[],
): Promise<Result<void, Error>> {
  const pending = pendingFeedback.get(panelId)
  if (pending === undefined) {
    return Err(new Error("This submission's feedback was already sent or was never asked for."))
  }
  const sent = await actionContext.startup.langs.submitSubmissionFeedback(pending.answerUrl, {
    status: answers.map(({ questionId, answer }) => ({ question_id: questionId, answer })),
  })
  if (sent.err) {
    return sent
  }
  pendingFeedback.delete(panelId)
  const { view } = pending
  if (view.feedback) {
    showSubmissionView(pending.panel, { ...view, feedback: { ...view.feedback, isSent: true } })
  }
  return Ok.EMPTY
}
