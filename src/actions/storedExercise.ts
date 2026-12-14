import type { Result } from "ts-results"
import { Err, Ok } from "ts-results"

import type { LocalCourseExercise } from "../../shared/lib"
import { LocalCourseData } from "../../shared/lib"
import type { WorkspaceExercise } from "../api/workspaceManager"
import { displayNameOf } from "../api/workspaceManager"
import type { StoredExercise } from "../config/userdata"
import { BrowserOnlyExerciseError, ChapterNotOpenError, ExerciseRemovedError } from "../errors"
import { Logger, proseDateTime } from "../utilities"
import { refreshCourseFor } from "./refreshCourse"
import type { ReadyActionContext } from "./types"

/**
 * The stored course data of an exercise on disk. Errs when its course is still added but does
 * not list it: with `ChapterNotOpenError` while its chapter has not opened yet, otherwise with
 * `ExerciseRemovedError`, as after the teacher removed it.
 */
export function storedExerciseOf(
  actionContext: ReadyActionContext,
  exercise: Pick<WorkspaceExercise, "id" | "courseId" | "exerciseSlug" | "displayName">,
): Result<StoredExercise, Error> {
  const { userData } = actionContext.startup
  const stored = userData.getExercise(exercise.id)
  const course = userData.getCourse(exercise.courseId)
  const closedChapter = course.ok
    ? LocalCourseData.getClosedChapterOf(course.val, exercise.id)
    : undefined
  if (stored.err && closedChapter) {
    const when = proseDateTime(closedChapter.opensAt) ?? "later"
    return Err(
      new ChapterNotOpenError(
        `${displayNameOf(exercise)} is in the chapter "${closedChapter.name}", which opens ${when}.` +
          " Until then it can't be submitted. Its files stay on this computer, and Run Tests" +
          " still works.",
      ),
    )
  }
  if (stored.err && course.ok) {
    return Err(
      new ExerciseRemovedError(
        `${displayNameOf(exercise)} was removed from the course, so it can no longer be ` +
          "submitted or restored. Its files stay on this computer, and Run Tests still works.",
      ),
    )
  }
  return stored
}

/**
 * `stored`, unless it is now done on the course page: then rechecked against a refreshed course,
 * as the teacher may have moved it back to VS Code. Errs with `BrowserOnlyExerciseError` while it
 * stays on the course page, which tmc-langs would refuse with no reason the student can act on.
 *
 * @param refused What cannot be done, e.g. "submitted from VS Code".
 */
export async function storedExerciseInEditor(
  actionContext: ReadyActionContext,
  exercise: Pick<WorkspaceExercise, "id" | "courseId" | "exerciseSlug" | "displayName">,
  stored: StoredExercise,
  refused: string,
): Promise<Result<StoredExercise, Error>> {
  if (!browserOnlyRefusal(actionContext, stored.exercise, refused)) {
    return Ok(stored)
  }
  const updated = await refreshCourseFor(actionContext, exercise.courseId)
  if (updated.err) {
    Logger.warn("Failed to recheck whether the exercise is done on the course page.", updated.val)
  }
  const current = storedExerciseOf(actionContext, exercise)
  if (current.err) {
    return current
  }
  const refusal = browserOnlyRefusal(actionContext, current.val.exercise, refused)
  return refusal ? Err(refusal) : current
}

function browserOnlyRefusal(
  { settings }: ReadyActionContext,
  exercise: LocalCourseExercise,
  refused: string,
): BrowserOnlyExerciseError | undefined {
  if (exercise.kind !== "mooc" || !exercise.data.browserOnly) {
    return undefined
  }
  const { name, isBrowserTask, pageUrl } = exercise.data
  const message =
    isBrowserTask && !settings.getShowBrowserExercises()
      ? `${name} is done on the course page. Turn on the Show Browser Exercises setting to ` +
        "work on it here."
      : `${name} is now done on the course page, so it can't be ${refused}.`
  return new BrowserOnlyExerciseError(message, pageUrl)
}
