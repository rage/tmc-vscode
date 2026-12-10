import * as vscode from "vscode"

import type { ExerciseMenuAction, PartMenuAction } from "../../shared/lib"
import {
  ExerciseMenuTargetSchema,
  LocalCourseData,
  NOT_LOGGED_IN_MESSAGE,
  PartMenuTargetSchema,
  exerciseMaterialUrl,
} from "../../shared/lib"
import { downloadCourseExercises } from "../actions"
import type { ReadyActionContext } from "../actions/types"
import { reportFailureIn, withOperation } from "../api/withOperation"
import { SHOW_SUBMISSION_SIZE_COMMAND } from "../errors"
import { courseView } from "../ui/courseHome"
import { partLabel } from "../ui/courseViewModel"
import { shownCourseHome } from "../ui/shownCourseHome"
import { performSidebarExerciseAction } from "../ui/sidebar/exerciseActions"
import { downloadableExercisesOf, partPageUrl } from "../ui/sidebar/sidebarState"
import { registeredSidebar } from "../ui/sidebar/sidebarView"
import { SIDEBAR_VIEW_ID } from "../ui/sidebar/viewId"
import { Logger, openWebLink } from "../utilities"

/**
 * Runs an exercise context-menu action of the sidebar.
 *
 * @param target What VS Code passes a `webview/context` command: the element's
 * `data-vscode-context` (see `exerciseMenuContext`).
 */
export async function runExerciseMenuAction(
  actionContext: ReadyActionContext,
  target: unknown,
  action: ExerciseMenuAction,
): Promise<void> {
  const parsed = ExerciseMenuTargetSchema.safeParse(target)
  if (!parsed.success) {
    Logger.warn("Ignoring an exercise menu action without an exercise")
    return
  }
  const exerciseId = parsed.data.tmcExercise
  const { userData, workspaceManager } = actionContext.startup
  const onDisk = workspaceManager.getExercise(exerciseId)
  switch (action) {
    case "runTests":
    case "submissionSize":
    case "revealInExplorer":
    case "revealInOS":
      if (onDisk) {
        await vscode.commands.executeCommand(FILE_COMMANDS[action], onDisk.uri)
      }
      return
    case "copyLink": {
      const stored = userData.getExercise(exerciseId)
      const url =
        stored.ok && stored.val.exercise.kind === "mooc"
          ? exerciseMaterialUrl(stored.val.exercise.data)
          : undefined
      if (url) {
        await vscode.env.clipboard.writeText(url)
        actionContext.dialog.statusMessage("Copied the exercise link.")
      } else if (stored.ok) {
        reportFailureIn(
          actionContext.dialog,
          shownCourseHome.failureSink(LocalCourseData.getCourseId(stored.val.course)),
          "This exercise has no page in the course material.",
        )
      }
      return
    }
    default:
      await performSidebarExerciseAction(actionContext, exerciseId, action)
  }
}

const FILE_COMMANDS = {
  runTests: "tmc.testExercise",
  submissionSize: SHOW_SUBMISSION_SIZE_COMMAND,
  revealInExplorer: "revealInExplorer",
  revealInOS: "revealFileInOS",
} as const

/** Runs a part context-menu action of the sidebar; `target` is as for {@link runExerciseMenuAction}. */
export async function runPartMenuAction(
  actionContext: ReadyActionContext,
  target: unknown,
  action: PartMenuAction,
): Promise<void> {
  if (action === "collapseAll" || action === "expandAll") {
    // Keeps the keyboard in the list the menu came from.
    await vscode.commands.executeCommand(`${SIDEBAR_VIEW_ID}.focus`)
    registeredSidebar()?.setAllPartsOpen(action === "expandAll")
    return
  }
  const parsed = PartMenuTargetSchema.safeParse(target)
  if (!parsed.success) {
    Logger.warn("Ignoring a part menu action without a part")
    return
  }
  const { tmcCourse: courseId, tmcPart: partKey } = parsed.data
  const { dialog } = actionContext
  const shownIn = shownCourseHome.failureSink(courseId)
  const course = actionContext.startup.userData.getCourse(courseId)
  const part = course.ok
    ? courseView(actionContext, course.val, new Date()).find(
        (candidate) => candidate.key === partKey,
      )
    : undefined
  if (!course.ok || !part) {
    Logger.warn("Ignoring a part menu action on a part its course does not have")
    return
  }
  if (action === "openPage") {
    const url = partPageUrl(part)
    if (url) {
      await openWebLink(url)
    } else {
      reportFailureIn(
        dialog,
        shownIn,
        `${partLabel(part.name)} has no page in the course material.`,
      )
    }
    return
  }
  if (!actionContext.authState.loggedIn) {
    reportFailureIn(dialog, shownIn, NOT_LOGGED_IN_MESSAGE)
    return
  }
  const ids = downloadableExercisesOf(part).map(({ id }) => id)
  if (ids.length === 0) {
    reportFailureIn(
      dialog,
      shownIn,
      `Every exercise of ${partLabel(part.name)} is already downloaded.`,
    )
    return
  }
  await withOperation(
    dialog,
    {
      failure: `Could not download the exercises of ${LocalCourseData.getCourseTitle(course.val)}.`,
      shownIn,
    },
    () => downloadCourseExercises(actionContext, courseId, ids, "coursesView"),
  )
}
