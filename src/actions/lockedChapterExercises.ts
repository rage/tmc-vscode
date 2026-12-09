import {
  ExerciseIdentifier,
  isExerciseAwaitingUnlock,
  LocalCourseData,
  LocalCourseExercise,
} from "../../shared/lib"
import { ExerciseStatus } from "../api/workspaceManager"
import { Logger } from "../utilities"
import { closeExerciseEditors } from "../window/exerciseDocuments"
import type { ReadyActionContext } from "./types"

function awaitingUnlock(course: LocalCourseData): Set<string> {
  return new Set(
    LocalCourseData.getExercises(course)
      .filter((exercise) => isExerciseAwaitingUnlock(exercise))
      .map((exercise) => ExerciseIdentifier.key(LocalCourseExercise.getId(exercise))),
  )
}

/**
 * Keeps the course workspace free of exercises in chapters the student has not unlocked yet,
 * and brings back the ones whose chapter has unlocked since `before`.
 *
 * Never fails: a refresh must not, for want of a folder that could not be moved.
 *
 * @param before The course as stored before the refresh; `after` is as stored now.
 */
export async function syncLockedChapterExercises(
  { startup }: ReadyActionContext,
  before: LocalCourseData,
  after: LocalCourseData,
): Promise<void> {
  if (after.kind !== "mooc") {
    return
  }
  const { workspaceManager } = startup
  const locked = awaitingUnlock(after)
  const wasLocked = awaitingUnlock(before)
  const ids = LocalCourseData.getExercises(after).map((exercise) =>
    LocalCourseExercise.getId(exercise),
  )
  const hasStatus = (id: ExerciseIdentifier, status: ExerciseStatus): boolean =>
    workspaceManager.getExercise(id)?.status === status
  const toClose = ids.filter(
    (id) => locked.has(ExerciseIdentifier.key(id)) && hasStatus(id, ExerciseStatus.Open),
  )
  const toReopen = ids.filter((id) => {
    const key = ExerciseIdentifier.key(id)
    return wasLocked.has(key) && !locked.has(key) && hasStatus(id, ExerciseStatus.Closed)
  })
  const courseName = LocalCourseData.getCourseName(after)
  if (toClose.length > 0) {
    const closed = await workspaceManager.closeCourseExercises(after.kind, courseName, toClose)
    if (closed.err) {
      Logger.warn("Failed to close the exercises of a locked chapter", closed.val)
    } else {
      await Promise.all(closed.val.map((exercise) => closeExerciseEditors(exercise)))
    }
  }
  if (toReopen.length > 0) {
    const opened = await workspaceManager.openCourseExercises(after.kind, courseName, toReopen)
    if (opened.err) {
      Logger.warn("Failed to reopen the exercises of an unlocked chapter", opened.val)
    }
  }
}
