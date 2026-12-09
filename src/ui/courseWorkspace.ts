import type { CourseIdentifier, ExerciseIdentifier } from "../../shared/lib"
import { LocalCourseData } from "../../shared/lib"
import type { ReadyActionContext } from "../actions/types"
import { isAiAllowed } from "../api/aiRestriction"
import type { WorkspaceExercise } from "../api/workspaceManager"
import { openWorkspace } from "../commands/openWorkspace"

/** Whether this window is `courseId`'s course workspace. */
export function isCourseWorkspaceOpen(
  { startup }: ReadyActionContext,
  courseId: CourseIdentifier,
): boolean {
  const course = startup.userData.getCourse(courseId)
  const { activeCourse, activeCourseBackend } = startup.workspaceManager
  return (
    course.ok &&
    activeCourseBackend === course.val.kind &&
    activeCourse === LocalCourseData.getCourseName(course.val)
  )
}

/**
 * Opens `courseId`'s course workspace, where `exerciseId`, already on disk, then opens and
 * shows, so the workspace's settings apply to it.
 *
 * @returns Whether the open was handed to VS Code; `false` when it was declined or cannot be
 * done, in which case the caller opens the exercise here.
 */
export async function openExerciseInCourseWorkspace(
  actionContext: ReadyActionContext,
  courseId: CourseIdentifier,
  exerciseId: ExerciseIdentifier,
): Promise<boolean> {
  const { userData, workspaceManager } = actionContext.startup
  const course = userData.getCourse(courseId)
  if (course.err || !workspaceManager.getExercise(exerciseId)) {
    return false
  }
  return openWorkspace(actionContext, course.val, exerciseId)
}

/**
 * For an exercise command that must run in its course workspace: opens that workspace, where
 * `exercise` then opens, unless this window is it or the course needs no restriction.
 *
 * @returns Whether the open was handed to VS Code, so the command does not run here.
 */
export async function openCourseWorkspaceForCommand(
  actionContext: ReadyActionContext,
  exercise: Pick<WorkspaceExercise, "id" | "courseId">,
): Promise<boolean> {
  const course = actionContext.startup.userData.getCourse(exercise.courseId)
  if (
    course.err ||
    isAiAllowed(course.val) ||
    isCourseWorkspaceOpen(actionContext, exercise.courseId)
  ) {
    return false
  }
  return openExerciseInCourseWorkspace(actionContext, exercise.courseId, exercise.id)
}
