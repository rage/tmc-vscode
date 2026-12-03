import type { Result } from "ts-results"

import type { CourseIdentifier } from "../../shared/lib"
import { ActionKeys, isRefreshKey, LocalCourseData } from "../../shared/lib"
import type { ActionFeedback, ActionSpec } from "../ui/actionRegistry"
import { actionRegistry } from "../ui/actionRegistry"
import { Logger } from "../utilities"
import { refreshLocalExercises } from "./refreshLocalExercises"
import type { ReadyActionContext } from "./types"
import type { CourseUpdate } from "./updateCourse"
import { updateCourse } from "./updateCourse"

/**
 * The action that refreshes one course's data, whoever asks for it: a second ask joins the one
 * running, and any other refresh is waited for, as two would interleave writes to the stored
 * courses. Run it with {@link runCourseRefresh}.
 *
 * @param feedback How the asker shows it; a join keeps the first asker's.
 */
export function courseRefreshSpec(
  actionContext: ReadyActionContext,
  courseId: CourseIdentifier,
  feedback: ActionFeedback,
): ActionSpec {
  const course = actionContext.startup.userData.getCourse(courseId)
  return {
    key: ActionKeys.course(courseId, "refresh"),
    label: `Refreshing ${course.ok ? LocalCourseData.getCourseTitle(course.val) : "the course"}`,
    feedback,
    screen: { kind: "courseHome", courseId },
    whenRunning: "join",
    conflictsWith: isRefreshKey,
  }
}

/** The body of {@link courseRefreshSpec}'s action: `updateCourse`, then a rescan of the disk. */
export async function runCourseRefresh(
  actionContext: ReadyActionContext,
  courseId: CourseIdentifier,
): Promise<Result<CourseUpdate, Error>> {
  const updated = await updateCourse(actionContext, courseId)
  // `updateCourse` does not rescan, and a course update can drop exercises still on disk.
  const rescanned = await refreshLocalExercises(actionContext)
  if (rescanned.err) {
    Logger.warn("Failed to rescan the local exercises", rescanned.val)
  }
  return updated
}

/**
 * Refreshes one course's data for another action that needs it current, such as a submit's
 * checks: shares a refresh of the course already running, or waits for any other refresh first.
 * Reports nothing.
 */
export function refreshCourseFor(
  actionContext: ReadyActionContext,
  courseId: CourseIdentifier,
): Promise<Result<CourseUpdate, Error>> {
  return actionRegistry.start(
    courseRefreshSpec(actionContext, courseId, { kind: "background" }),
    () => runCourseRefresh(actionContext, courseId),
  )
}
