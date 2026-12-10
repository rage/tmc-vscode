import * as vscode from "vscode"

import type { ReadyActionContext } from "../actions/types"
import { exerciseFor } from "../api/workspaceManager"
import { registeredSidebar } from "../ui/sidebar/sidebarView"
import { SIDEBAR_VIEW_ID } from "../ui/sidebar/viewId"

/**
 * Shows the exercise in the TestMyCode sidebar, scrolled to and focused.
 *
 * @param resource A file or folder of the exercise; the active editor's exercise when omitted.
 */
export async function revealExerciseInSidebar(
  actionContext: ReadyActionContext,
  resource: vscode.Uri | undefined,
): Promise<void> {
  const exercise = exerciseFor(actionContext.startup.workspaceManager, resource)
  const sidebar = registeredSidebar()
  if (exercise && sidebar && actionContext.startup.userData.getCourse(exercise.courseId).ok) {
    await sidebar.revealExercise(exercise.courseId, exercise.id)
  } else {
    await vscode.commands.executeCommand(`${SIDEBAR_VIEW_ID}.focus`)
  }
}
