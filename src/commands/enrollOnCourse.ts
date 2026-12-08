import * as vscode from "vscode"

import type { CourseIdentifier } from "../../shared/lib"
import { LocalCourseData } from "../../shared/lib"
import { refreshCourseFor } from "../actions/refreshCourse"
import type { ReadyActionContext } from "../actions/types"
import { MOOC_BACKEND_URL } from "../config/constants"
import { openWebLink } from "../utilities"
import { pickCourse } from "./pickCourse"

/**
 * Opens a courses.mooc.fi course's page, where the student enrolls on it, and refreshes the
 * course once the student comes back to VS Code.
 *
 * @param courseId The course; when omitted, the one courses.mooc.fi last refused the student on,
 * else one the student picks.
 */
export async function enrollOnCourse(
  actionContext: ReadyActionContext,
  courseId?: CourseIdentifier,
): Promise<void> {
  const { userData } = actionContext.startup
  const notEnrolled = userData
    .getCourses()
    .filter((course) => LocalCourseData.isNotEnrolled(course))
  const [only, ...others] = notEnrolled
  const target =
    courseId ??
    (only && others.length === 0
      ? LocalCourseData.getCourseId(only)
      : await pickCourse(actionContext, {
          title: "Enroll on a Course",
          placeHolder: "Which course do you want to enroll on?",
        }))
  if (!target) {
    return
  }
  const course = userData.getCourse(target)
  // Without the course's own page, the site's front page is where the student finds it.
  const url =
    (course.ok ? LocalCourseData.getMaterialUrl(course.val) : undefined) ?? MOOC_BACKEND_URL
  if (!(await openWebLink(url))) {
    return
  }
  pendingRefresh?.dispose()
  let hasLeft = false
  const comeBack = vscode.window.onDidChangeWindowState((state) => {
    if (!state.focused) {
      hasLeft = true
    } else if (hasLeft) {
      comeBack.dispose()
      void refreshCourseFor(actionContext, target)
    }
  })
  pendingRefresh = comeBack
}

// One refresh waits at a time: enrolling again replaces it.
let pendingRefresh: vscode.Disposable | undefined
