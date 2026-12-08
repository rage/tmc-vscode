import * as path from "path"

import type * as vscode from "vscode"

import { showSubmissionSize as showSize } from "../actions"
import type { ReadyActionContext } from "../actions/types"
import { exerciseFor } from "../api/workspaceManager"

/**
 * Shows what the exercise's submission is made of and how it compares with the size limit.
 *
 * @param resource An exercise file or folder; the active editor's exercise when omitted.
 */
export function showSubmissionSize(
  actionContext: ReadyActionContext,
  resource: vscode.Uri | undefined,
): void {
  const exercise = exerciseFor(actionContext.startup.workspaceManager, resource)
  if (!exercise) {
    void actionContext.dialog.errorNotification(
      resource
        ? `${path.basename(resource.fsPath)} is not part of a course exercise.`
        : "Open a file of an exercise first.",
    )
    return
  }
  showSize(actionContext, exercise, false)
}
