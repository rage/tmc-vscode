import * as vscode from "vscode"

import type { ExerciseIdentifier, SidebarExerciseAction } from "../../../shared/lib"
import {
  assertUnreachable,
  exerciseMaterialUrl,
  LocalCourseData,
  NOT_LOGGED_IN_MESSAGE,
} from "../../../shared/lib"
import type { ReadyActionContext } from "../../actions/types"
import { reportFailureIn } from "../../api/withOperation"
import { SHOW_SUBMISSION_SIZE_COMMAND } from "../../errors"
import { Logger, openWebLink } from "../../utilities"
import { runExerciseAction } from "../courseActions"
import { lastExerciseReached, showCourseHomeAfterLastExercise } from "../lastExerciseReached"
import { shownCourseHome } from "../shownCourseHome"

/** The command each block action runs on the exercise's folder; it opens the workspace itself. */
const EXERCISE_COMMANDS = {
  runProgram: "tmc.runProgram",
  runTests: "tmc.testExercise",
  submit: "tmc.submitExercise",
  nextExercise: "tmc.openNextExercise",
  showResults: "tmc.showExerciseResults",
  getHelp: "tmc.pasteExercise",
  modelSolution: "tmc.showModelSolution",
  submissionSize: SHOW_SUBMISSION_SIZE_COMMAND,
} as const satisfies Partial<Record<SidebarExerciseAction, string>>

/**
 * Does `action` on the exercise as the sidebar's buttons and menus do, with its failures shown
 * in the sidebar. The caller has checked that the exercise is one to act on.
 */
export async function performSidebarExerciseAction(
  actionContext: ReadyActionContext,
  exerciseId: ExerciseIdentifier,
  action: SidebarExerciseAction,
): Promise<void> {
  const { userData, workspaceManager } = actionContext.startup
  const stored = userData.getExercise(exerciseId)
  const courseId = stored.ok ? LocalCourseData.getCourseId(stored.val.course) : undefined
  if (!courseId) {
    Logger.warn("Ignoring a sidebar action on an exercise that is not in a course")
    return
  }
  const shownIn = shownCourseHome.failureSink(courseId)
  const isDownloadNeeded =
    (action === "open" || action === "download") && !workspaceManager.getExercise(exerciseId)
  // The click asked for this exercise, so it answers here, beyond the logged-out notice.
  if (isDownloadNeeded && !actionContext.authState.loggedIn) {
    void actionContext.dialog.notification(NOT_LOGGED_IN_MESSAGE, [
      "Log In",
      (): void => void vscode.commands.executeCommand("tmc.showMoocLogin"),
    ])
    return
  }
  switch (action) {
    case "open":
      lastExerciseReached.clear(courseId)
      await runExerciseAction(actionContext, courseId, exerciseId, "open", shownIn)
      return
    case "download":
      await runExerciseAction(actionContext, courseId, exerciseId, "download", shownIn)
      return
    case "reset":
      await runExerciseAction(actionContext, courseId, exerciseId, "reset", shownIn)
      return
    case "submissionHistory":
      await runExerciseAction(actionContext, courseId, exerciseId, "downloadOldSubmission", shownIn)
      return
    case "logInToSubmit":
      await vscode.commands.executeCommand("tmc.showMoocLogin")
      return
    case "courseHome":
      await showCourseHomeAfterLastExercise(courseId)
      return
    case "exercisePage": {
      const url = exercisePageUrlOrReport(actionContext, exerciseId)
      if (url) {
        await openWebLink(url)
      }
      return
    }
    case "runProgram":
    case "runTests":
    case "submit":
    case "nextExercise":
    case "showResults":
    case "getHelp":
    case "modelSolution":
    case "submissionSize": {
      const onDisk = workspaceManager.getExercise(exerciseId)
      if (!onDisk) {
        reportFailureIn(actionContext.dialog, shownIn, "This exercise is not downloaded.")
        return
      }
      await vscode.commands.executeCommand(EXERCISE_COMMANDS[action], onDisk.uri)
      return
    }
    default:
      assertUnreachable(action)
  }
}

/**
 * The exercise's page in the course material; `undefined` when it has none, which is reported in
 * the sidebar, or when no course holds it.
 */
export function exercisePageUrlOrReport(
  actionContext: ReadyActionContext,
  exerciseId: ExerciseIdentifier,
): string | undefined {
  const stored = actionContext.startup.userData.getExercise(exerciseId)
  if (stored.err) {
    return undefined
  }
  const { exercise, course } = stored.val
  const url = exercise.kind === "mooc" ? exerciseMaterialUrl(exercise.data) : undefined
  if (!url) {
    reportFailureIn(
      actionContext.dialog,
      shownCourseHome.failureSink(LocalCourseData.getCourseId(course)),
      "This exercise has no page in the course material.",
    )
  }
  return url
}
