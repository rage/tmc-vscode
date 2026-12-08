import type { CourseIdentifier, ExerciseIdentifier } from "../../shared/lib"
import {
  ActionKeys,
  ExerciseIdentifier as ExerciseIdentifierNs,
  LocalCourseData,
  LocalCourseExercise,
} from "../../shared/lib"
import { closeExercises as closeExercisesAction, downloadAndOpenExercises } from "../actions"
import type { DownloadProgressPlace } from "../actions"
import type { ReadyActionContext } from "../actions/types"
import type { FailureSink } from "../api/withOperation"
import { ExerciseStatus } from "../api/workspaceManager"
import { countOf } from "../utilities"
import type { ActionFeedback } from "./actionRegistry"
import { folderOperation, runAction } from "./actionRegistry"
import { SIDEBAR_VIEW_ID } from "./sidebar/viewId"

/** Where an open or close shows when no screen asked for it: the sidebar's progress bar. */
const SIDEBAR_FEEDBACK: ActionFeedback = { kind: "view", viewId: SIDEBAR_VIEW_ID }

/** What opening or closing `ids` is called while it runs, e.g. "Opening 3 exercises". */
function folderLabel(verb: "Opening" | "Closing", ids: readonly ExerciseIdentifier[]): string {
  return ids.length === 1 ? `${verb} the exercise` : `${verb} ${countOf(ids.length, "exercise")}`
}

/**
 * Opens exercises of one course, downloading any that are not on disk, and warns when the
 * course then has too many open.
 *
 * @param progressPlace See `DownloadProgressPlace`.
 * @param shownIn The screen the student opened them from, which shows the failure and the warning.
 * @param onDownloaded See `downloadAndOpenExercises`.
 */
export async function openCourseExercises(
  actionContext: ReadyActionContext,
  courseId: CourseIdentifier,
  ids: ExerciseIdentifier[],
  progressPlace?: DownloadProgressPlace,
  shownIn?: FailureSink,
  onDownloaded?: () => Promise<void>,
): Promise<void> {
  const { dialog } = actionContext
  const feedback: ActionFeedback = shownIn
    ? { kind: "screen", screen: { kind: "courseHome", courseId } }
    : SIDEBAR_FEEDBACK
  const opened = await runAction(
    dialog,
    {
      ...folderOperation(ids, "opening", folderLabel("Opening", ids), feedback),
      failure: { failure: "Failed to open the exercises.", ...(shownIn ? { shownIn } : {}) },
      retry: () =>
        void openCourseExercises(
          actionContext,
          courseId,
          ids,
          progressPlace,
          shownIn,
          onDownloaded,
        ),
    },
    () => downloadAndOpenExercises(actionContext, ids, courseId, progressPlace, onDownloaded),
  )
  const openLimit = opened.ok ? opened.val.exceededOpenLimit : undefined
  if (openLimit === undefined) {
    return
  }
  const tooMany = `You have over ${openLimit} exercises open, which can slow VS Code down. Close the ones you have finished.`
  if (shownIn?.isVisible()) {
    // The screen offers Close Completed Exercises itself.
    shownIn.show(tooMany, undefined, "warning")
  } else {
    void dialog.warningNotification(tooMany, [
      "Close Completed Exercises",
      (): void => void closeCompletedExercises(actionContext, courseId),
    ])
  }
}

/** Closes every open exercise of the course that has been passed. */
export async function closeCompletedExercises(
  actionContext: ReadyActionContext,
  courseId: CourseIdentifier,
): Promise<void> {
  const { dialog } = actionContext
  const { userData, workspaceManager } = actionContext.startup
  const failure = "Failed to close the completed exercises."
  const course = userData.getCourse(courseId)
  if (course.err) {
    void dialog.reportError(failure, course.val)
    return
  }
  const courseName = LocalCourseData.getCourseName(course.val)
  const passed = new Set(
    LocalCourseData.getExercises(course.val)
      .filter((ex) => ex.data.passed)
      .map((ex) => ExerciseIdentifierNs.key(LocalCourseExercise.getId(ex))),
  )
  const ids: ExerciseIdentifier[] = workspaceManager
    .getExercisesByCourseSlug(course.val.kind, courseName)
    .filter(
      (ex) => ex.status === ExerciseStatus.Open && passed.has(ExerciseIdentifierNs.key(ex.id)),
    )
    .map((ex) => ex.id)
  if (ids.length === 0) {
    void dialog.notification("No completed exercises are open.")
    return
  }
  await runAction(
    dialog,
    {
      ...folderOperation(
        ids,
        "closing",
        `Closing ${countOf(ids.length, "completed exercise")}`,
        SIDEBAR_FEEDBACK,
      ),
      key: ActionKeys.course(courseId, "closeCompleted"),
      holds: ids.map((id) => ActionKeys.exerciseFolder(id)),
      failure: { failure },
    },
    async () => {
      const closed = await closeExercisesAction(actionContext, ids, courseId)
      if (closed.ok) {
        dialog.statusMessage(`Closed ${countOf(closed.val.length, "completed exercise")}.`)
      }
      return closed
    },
  )
}
