import type { ActionKey, SidebarAction, SidebarPanel } from "../../../../shared/lib"
import {
  ActionKeys,
  CourseIdentifier,
  courseHomeActionKey,
  ExerciseIdentifier,
} from "../../../../shared/lib"
import { runningActions } from "../../utilities/runningActions.svelte"

/**
 * The key a sidebar button shows as pending: the running action it starts where the host has one,
 * else a key of its own, pending from the click until the host settles it.
 */
export function sidebarActionKey(action: SidebarAction): ActionKey {
  switch (action.kind) {
    case "logIn":
      return ActionKeys.global("login")
    case "logOut":
      return ActionKeys.global("logout")
    case "refresh":
      return ActionKeys.global("refresh")
    case "addCourse":
    case "trustWorkspace":
      return `sidebar/${action.kind}`
    case "selectCourse":
    case "enrollAgain":
      return `sidebar/${action.kind}/${CourseIdentifier.key(action.courseId)}`
    case "course":
      return courseHomeActionKey(action.courseId, action.action)
    case "installLanguageExtension":
      return ActionKeys.languageExtension(action.extensionId)
    case "exercise":
      switch (action.action) {
        case "runTests":
          return ActionKeys.testRequest(action.exerciseId)
        case "open":
          return ActionKeys.exerciseFolder(action.exerciseId)
        case "submit":
        case "logInToSubmit":
        case "download":
        case "reset":
          return ActionKeys.exercise(action.exerciseId)
        default:
          return `sidebar/exercise/${ExerciseIdentifier.key(action.exerciseId)}/${action.action}`
      }
  }
}

/** Sends `action` from `panel` as one the host settles, unless its key is pending already. */
export function sendSidebarAction(panel: SidebarPanel, action: SidebarAction): void {
  const sourcePanel = { id: panel.id, type: panel.type }
  runningActions.start(sidebarActionKey(action), (actionId) => ({
    type: "sidebarAction",
    sourcePanel,
    actionId,
    action,
  }))
}

/** Whether `action`'s button is to show as pending. */
export function isSidebarActionPending(action: SidebarAction): boolean {
  return runningActions.isPending(sidebarActionKey(action))
}
