import * as vscode from "vscode"

import type { SidebarAction } from "../../../shared/lib"
import { assertUnreachable, CourseIdentifier, LocalCourseData } from "../../../shared/lib"
import type { ReadyActionContext } from "../../actions/types"
import { languageExtensionById } from "../../api/languageExtensions"
import { runCourseAction } from "../../ui/courseActions"
import { isCourseWorkspaceOpen } from "../../ui/courseWorkspace"
import { installWithFeedback } from "../../ui/languageExtensionOffer"
import { shownCourseHome } from "../../ui/shownCourseHome"
import { performSidebarExerciseAction } from "../../ui/sidebar/exerciseActions"
import { registeredSidebar } from "../../ui/sidebar/sidebarView"
import { Logger } from "../../utilities"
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

async function runSidebarExerciseAction(
  actionContext: ReadyActionContext,
  { exerciseId, action }: Extract<SidebarAction, { kind: "exercise" }>,
): Promise<void> {
  const { userData } = actionContext.startup
  const stored = userData.getExercise(exerciseId)
  const courseId = stored.ok ? LocalCourseData.getCourseId(stored.val.course) : undefined
  const shownCourse = registeredSidebar()?.shownCourse
  // The id comes from the webview, so it may only name an exercise of the course shown.
  if (!courseId || !shownCourse || !CourseIdentifier.equals(courseId, shownCourse)) {
    Logger.warn("Ignoring a sidebar action on an exercise of a course it does not show")
    return
  }
  await performSidebarExerciseAction(actionContext, exerciseId, action)
}
