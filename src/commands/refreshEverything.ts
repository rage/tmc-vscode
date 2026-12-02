import type { Result } from "ts-results"
import { Err, Ok } from "ts-results"

import { ActionKeys, isRefreshKey, LocalCourseData } from "../../shared/lib"
import type { AiPolicyChange, CourseUpdateOptions } from "../actions"
import { checkForCourseUpdates } from "../actions"
import type { ReadyActionContext } from "../actions/types"
import type { OperationWarning } from "../api/withOperation"
import { reportFailureIn, reportWarnings } from "../api/withOperation"
import type { ActionRun, ActionSpec } from "../ui/actionRegistry"
import { runAction } from "../ui/actionRegistry"
import { recentPolicyChanges } from "../ui/recentPolicyChanges"
import { shownCourseHome } from "../ui/shownCourseHome"
import { COURSES_VIEW_ID } from "../ui/treeview/treeview"
import { offerNewExercises } from "./offerNewExercises"
import { showCourseHomeButton } from "./showCourseHome"
import { updateExercises } from "./updateExercises"

const REFRESH_FAILED = "Failed to check for course updates."

const REFRESH_BUSY = "A refresh is already in progress."

/** How a refresh runs; see {@link refreshEverything}. */
type RefreshOptions = {
  silent: boolean
  isQueuedWhenBusy?: boolean
  offersNewExercises?: boolean
  isPromptless?: boolean
} & CourseUpdateOptions

/**
 * The extension's one background refresh: course data first, then the exercise
 * update check.
 *
 * Activation, the maintenance poll and the tail of each submit all want this. A call made while
 * another refresh runs comes back as a `BottleneckError`, unless it asks to be queued.
 *
 * @param courseId Refresh only that course's data; the exercise update check
 * always covers every course.
 * @param silent Logs a failed refresh, or one rejected as already running, instead
 * of notifying, and runs the exercise update check quietly. A refresh that fails runs
 * that check quietly either way: its own failure is the one report, and stale course
 * data cannot vouch for "All exercises are up to date." A refresh that is not silent
 * bypasses the CLI's cached update check.
 * @param isQueuedWhenBusy While another refresh runs, runs this one once that one ends. Calls
 * queued meanwhile for the same course run together, as one refresh.
 * @param offersNewExercises `false` keeps the new exercises found for a later refresh to
 * act on, e.g. while a submission's result is what the student is reading.
 * @param isPromptless Offers neither new exercises nor exercise updates, for a window that
 * another one has just opened after offering them itself.
 */
export async function refreshEverything(
  actionContext: ReadyActionContext,
  options: RefreshOptions,
): Promise<Result<void, Error>> {
  const course = options.courseId && actionContext.startup.userData.getCourse(options.courseId)
  const whenRunning = options.isQueuedWhenBusy ? "queue" : "reject"
  const spec: ActionSpec = course?.ok
    ? {
        key: ActionKeys.course(LocalCourseData.getCourseId(course.val), "backgroundRefresh"),
        label: `Refreshing ${LocalCourseData.getCourseTitle(course.val)}`,
        feedback: { kind: "background" },
        screen: { kind: "courseHome", courseId: LocalCourseData.getCourseId(course.val) },
        whenRunning,
        conflictsWith: isRefreshKey,
        busyMessage: REFRESH_BUSY,
      }
    : {
        key: ActionKeys.global("backgroundRefresh"),
        label: "Refreshing courses",
        feedback: { kind: "background" },
        screen: { kind: "coursesView" },
        whenRunning,
        conflictsWith: isRefreshKey,
        busyMessage: REFRESH_BUSY,
      }
  return runAction(
    actionContext.dialog,
    { ...spec, failure: { failure: REFRESH_FAILED, silent: options.silent } },
    (run) => runRefresh(actionContext, options, run),
  )
}

/**
 * {@link refreshEverything} for the Courses view's refresh button: loud, with each finished course
 * advancing the view's progress bar. A refresh the student did not ask for is waited for first;
 * clicks made meanwhile share this refresh.
 */
export async function refreshCourses(actionContext: ReadyActionContext): Promise<void> {
  await runAction(
    actionContext.dialog,
    {
      key: ActionKeys.global("refresh"),
      label: "Fetching course updates",
      feedback: { kind: "view", viewId: COURSES_VIEW_ID },
      screen: { kind: "coursesView" },
      whenRunning: "join",
      conflictsWith: isRefreshKey,
      waitingLabel: () => "Fetching course updates once the running refresh ends",
      doneLabel: "Courses refreshed",
      failure: { failure: REFRESH_FAILED },
      isRetryable: true,
    },
    (run) => runRefresh(actionContext, { silent: false }, run),
  )
}

async function runRefresh(
  actionContext: ReadyActionContext,
  options: RefreshOptions,
  run: ActionRun,
): Promise<Result<void, Error>> {
  const { silent, courseId, isPromptless } = options
  const offersNewExercises = (options.offersNewExercises ?? true) && !isPromptless
  const refreshed = await checkForCourseUpdates(actionContext, {
    courseId,
    onProgress: (done, total) => run.report(total === 0 ? 1 : done / total),
    skipsRecentlyLostCourses: options.skipsRecentlyLostCourses,
  })
  if (refreshed.ok) {
    reportRefreshWarnings(actionContext, refreshed.val.warnings)
    announceAiPolicyChanges(actionContext, refreshed.val.aiPolicyChanges)
    if (offersNewExercises) {
      offerNewExercises(actionContext, refreshed.val.courses)
    }
  }
  const refreshFailure = refreshed.err ? refreshed.val : refreshed.val.failure
  await updateExercises(
    actionContext,
    isPromptless ? "promptless" : silent || refreshFailure ? "silent" : "loud",
  )
  return refreshFailure ? Err(refreshFailure) : Ok.EMPTY
}

/**
 * Shows the refresh's warnings, which concern the session rather than a course, in the course
 * home on screen if there is one, and otherwise in notifications.
 */
function reportRefreshWarnings(
  { dialog }: ReadyActionContext,
  warnings: readonly OperationWarning[],
): void {
  const shownCourse = shownCourseHome.courseId
  if (!shownCourse) {
    reportWarnings(dialog, warnings)
    return
  }
  for (const { headline, error } of warnings) {
    reportFailureIn(dialog, shownCourseHome.failureSink(shownCourse), headline, error)
  }
}

/**
 * Notes in its course home each course whose AI policy changed, and what that does to AI
 * assistance: the workspace follows the policy silently, and a refused submit would otherwise be
 * the first sign. A course whose home is not on screen is notified too.
 */
function announceAiPolicyChanges(
  { dialog }: ReadyActionContext,
  changes: readonly AiPolicyChange[],
): void {
  for (const { course } of changes) {
    const sentence = recentPolicyChanges.addChangeOf(course)
    const courseId = LocalCourseData.getCourseId(course)
    if (sentence !== undefined && !shownCourseHome.isShowing(courseId)) {
      void dialog.notification(
        `${LocalCourseData.getCourseTitle(course)} changed its AI policy: ${sentence}`,
        showCourseHomeButton(courseId),
      )
    }
  }
}
