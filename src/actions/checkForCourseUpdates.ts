import type { Result } from "ts-results"
import { Ok } from "ts-results"

import type { CourseIdentifier } from "../../shared/lib"
import { LocalCourseData } from "../../shared/lib"
import type { Warned } from "../api/withOperation"
import { failure } from "../api/withOperation"
import { LOST_COURSE_RECHECK_INTERVAL } from "../config/constants"
import { Logger, mapConcurrently } from "../utilities"
import { refreshLocalExercises } from "./refreshLocalExercises"
import type { ReadyActionContext } from "./types"
import type { AiPolicyChange } from "./updateCourse"
import { fetchMoocEnrollments, updateCourse } from "./updateCourse"

const COURSE_REFRESH_CONCURRENCY = 4

export interface CourseUpdateOptions {
  /** Refresh only this course instead of every added one. */
  courseId?: CourseIdentifier | undefined
  /** Called as each course finishes, for a progress indicator. */
  onProgress?: ((done: number, total: number) => void) | undefined
  /**
   * Leaves out a course its backend refused less than `LOST_COURSE_RECHECK_INTERVAL` ago, for an
   * unprompted refresh: access rarely comes back within hours, and the student can refresh it.
   */
  skipsRecentlyLostCourses?: boolean | undefined
  /** Also moves Explorer's exercise folders to the fetched names and order. */
  isExplorerRefresh?: boolean | undefined
}

/** What a pass of {@link checkForCourseUpdates} left behind. */
export interface CourseUpdates extends Warned {
  /** Every course read back after the pass, whether or not its own refresh succeeded. */
  courses: LocalCourseData[]
  /** The courses whose AI-use policy changed since they were last stored. */
  aiPolicyChanges: AiPolicyChange[]
  /**
   * Names every course that could not be refreshed, the others having been; else why the local
   * exercises could not be rescanned after them.
   */
  failure: Error | undefined
}

/**
 * Re-fetches each added course's data.
 *
 * One course failing does not stop the rest, so that is reported in `failure` rather than as
 * an `Err`, which is only for a `courseId` that is not stored.
 */
export async function checkForCourseUpdates(
  actionContext: ReadyActionContext,
  options: CourseUpdateOptions = {},
): Promise<Result<CourseUpdates, Error>> {
  const { langs, userData } = actionContext.startup
  const { courseId, onProgress, skipsRecentlyLostCourses, isExplorerRefresh } = options
  let courses: LocalCourseData[]
  if (courseId) {
    const courseResult = userData.getCourse(courseId)
    if (courseResult.err) {
      return courseResult
    }
    courses = [courseResult.val]
  } else {
    courses = userData.getCourses()
  }
  if (skipsRecentlyLostCourses) {
    const now = Date.now()
    courses = courses.filter((course) => {
      const loss = course.data.accessLoss
      return loss === undefined || now - loss.checkedAt >= LOST_COURSE_RECHECK_INTERVAL
    })
  }

  Logger.info(`Checking for course updates for courses`)
  const moocEnrollments = courses.some((course) => course.kind === "mooc")
    ? await fetchMoocEnrollments(langs)
    : undefined
  let done = 0
  onProgress?.(done, courses.length)
  // Courses hold disjoint records and `UserData` serializes its own writes, so these
  // overlap; capped, since each is a CLI process contending for the credential lock.
  const refreshed = await mapConcurrently(courses, COURSE_REFRESH_CONCURRENCY, async (course) => {
    const id = LocalCourseData.getCourseId(course)
    const updateResult = await updateCourse(actionContext, id, moocEnrollments)
    onProgress?.(++done, courses.length)
    const reread = userData.getCourse(id)
    return {
      name: LocalCourseData.getCourseName(course),
      error: updateResult.err ? updateResult.val : reread.err ? reread.val : undefined,
      updated: reread.ok ? reread.val : undefined,
      warnings: updateResult.ok ? updateResult.val.warnings : [],
      aiPolicyChange: updateResult.ok ? updateResult.val.aiPolicyChange : undefined,
    }
  })
  // Once for the whole pass, not once per course: a course update can drop exercises the
  // backend no longer has, and only a rescan stops those still showing as open.
  const rescanned = await refreshLocalExercises(actionContext, undefined, isExplorerRefresh)
  const updatedCourses = refreshed
    .map((x) => x.updated)
    .filter((x): x is LocalCourseData => x !== undefined)
  const failures = refreshed.filter((x) => x.error !== undefined)
  for (const failed of failures) {
    Logger.warn(`Failed to update course ${failed.name}`, failed.error)
  }

  const names = failures.map((x) => x.name).join(", ")
  if (rescanned.err) {
    Logger.warn("Failed to rescan the local exercises after refreshing the courses", rescanned.val)
  }
  return Ok({
    courses: updatedCourses,
    warnings: refreshed.flatMap((x) => x.warnings),
    aiPolicyChanges: refreshed.flatMap((x) => (x.aiPolicyChange ? [x.aiPolicyChange] : [])),
    failure:
      failures.length > 0
        ? failure(`Could not fetch updates for ${names}.`, failures[0]?.error).val
        : rescanned.err
          ? rescanned.val
          : undefined,
  })
}
