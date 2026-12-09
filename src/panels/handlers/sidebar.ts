import * as vscode from "vscode"

import type { SidebarAction, SidebarExerciseAction } from "../../../shared/lib"
import {
  assertUnreachable,
  CourseIdentifier,
  exerciseMaterialUrl,
  LocalCourseData,
  NOT_LOGGED_IN_MESSAGE,
} from "../../../shared/lib"
import type { ReadyActionContext } from "../../actions/types"
import { languageExtensionById } from "../../api/languageExtensions"
import { reportFailureIn } from "../../api/withOperation"
import { SHOW_SUBMISSION_SIZE_COMMAND } from "../../errors"
import { runCourseAction, runExerciseAction } from "../../ui/courseActions"
import { isCourseWorkspaceOpen } from "../../ui/courseWorkspace"
import { installWithFeedback } from "../../ui/languageExtensionOffer"
import { lastExerciseReached } from "../../ui/lastExerciseReached"
import { shownCourseHome } from "../../ui/shownCourseHome"
import { registeredSidebar } from "../../ui/sidebar/sidebarView"
import { openWebLink, Logger } from "../../utilities"
import type { HandlerMap } from "../router"

/** The Sidebar's messages. */
export const sidebarHandlers = {
  sidebarAction: {
    requiresReady: true,
    async handle(message, { host, actionContext }): Promise<void> {
      if (host.route?.type !== "Sidebar" || host.route.id !== message.sourcePanel.id) {
        Logger.warn("Ignoring an action from a sidebar document that is gone")
        return
      }
      await runSidebarAction(actionContext, message.action)
    },
  },
} satisfies Partial<HandlerMap>

/** Sidebar actions that are an extension command and nothing more. */
const COMMAND_ACTIONS = {
  logIn: "tmc.showMoocLogin",
  logOut: "tmc.logout",
  addCourse: "tmc.showAddCourse",
  refresh: "tmcTreeView.refreshCourses",
  trustWorkspace: "tmc.trustCourseWorkspace",
  openSettings: "tmc.settings",
} as const satisfies Partial<Record<SidebarAction["kind"], string>>

function isCommandAction(
  action: SidebarAction,
): action is Extract<SidebarAction, { kind: keyof typeof COMMAND_ACTIONS }> {
  return Object.hasOwn(COMMAND_ACTIONS, action.kind)
}

async function runSidebarAction(
  actionContext: ReadyActionContext,
  action: SidebarAction,
): Promise<void> {
  if (isCommandAction(action)) {
    await vscode.commands.executeCommand(COMMAND_ACTIONS[action.kind])
    return
  }
  const { userData } = actionContext.startup
  switch (action.kind) {
    case "dismissFailure":
      registeredSidebar()?.dismissFailure(action.serial)
      return
    case "selectCourse": {
      // The id comes from the webview, so it may only name an added course.
      if (userData.getCourse(action.courseId).err) {
        return
      }
      await registeredSidebar()?.pickCourse(action.courseId)
      const { activeCourse } = actionContext.startup.workspaceManager
      // In another course's workspace the picked course's own replaces it; the dropdown says so.
      if (activeCourse !== undefined && !isCourseWorkspaceOpen(actionContext, action.courseId)) {
        await vscode.commands.executeCommand("tmc.openCourseWorkspace", action.courseId)
      }
      return
    }
    case "enrollAgain":
      if (userData.getCourse(action.courseId).ok) {
        await vscode.commands.executeCommand("tmc.enrollOnCourse", action.courseId)
      }
      return
    case "course":
      if (userData.getCourse(action.courseId).ok) {
        await runCourseAction(
          actionContext,
          action.courseId,
          action.action,
          shownCourseHome.failureSink(action.courseId),
        )
      }
      return
    case "exercise":
      await runSidebarExerciseAction(actionContext, action)
      return
    case "installLanguageExtension": {
      // The id comes from the webview, so it may only name an extension the sidebar offers.
      const extension = languageExtensionById(action.extensionId)
      const courseId = registeredSidebar()?.shownCourse
      if (extension && courseId) {
        await installWithFeedback(
          actionContext.dialog,
          extension,
          { kind: "screen", screen: { kind: "courseHome", courseId } },
          shownCourseHome.failureSink(courseId),
        )
      }
      return
    }
    default:
      assertUnreachable(action)
  }
}

/** The command each block action runs on the exercise's folder; it opens the workspace itself. */
const EXERCISE_COMMANDS = {
  runTests: "tmc.testExercise",
  submit: "tmc.submitExercise",
  nextExercise: "tmc.openNextExercise",
  showResults: "tmc.showExerciseResults",
  getHelp: "tmc.pasteExercise",
  modelSolution: "tmc.showModelSolution",
  submissionSize: SHOW_SUBMISSION_SIZE_COMMAND,
} as const satisfies Partial<Record<SidebarExerciseAction, string>>

async function runSidebarExerciseAction(
  actionContext: ReadyActionContext,
  { exerciseId, action }: Extract<SidebarAction, { kind: "exercise" }>,
): Promise<void> {
  const { userData, workspaceManager } = actionContext.startup
  const stored = userData.getExercise(exerciseId)
  const courseId = stored.ok ? LocalCourseData.getCourseId(stored.val.course) : undefined
  const shownCourse = registeredSidebar()?.shownCourse
  // The id comes from the webview, so it may only name an exercise of the course shown.
  if (!courseId || !shownCourse || !CourseIdentifier.equals(courseId, shownCourse)) {
    Logger.warn("Ignoring a sidebar action on an exercise of a course it does not show")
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
    case "exercisePage": {
      const exercise = stored.ok ? stored.val.exercise : undefined
      const url = exercise?.kind === "mooc" ? exerciseMaterialUrl(exercise.data) : undefined
      if (url) {
        await openWebLink(url)
      }
      return
    }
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
