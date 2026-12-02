import * as vscode from "vscode"

import { ActionKeys } from "../../shared/lib"
import { wipeExtensionData } from "../actions"
import type { ReadyActionContext } from "../actions/types"
import { runAction } from "../ui/actionRegistry"
import { Logger } from "../utilities"

export async function wipe(
  actionContext: ReadyActionContext,
  context: vscode.ExtensionContext,
): Promise<void> {
  const { authState, dialog } = actionContext
  const { resources, workspaceManager } = actionContext.startup
  const projectsDirectory = resources.projectsDirectory
  if (!projectsDirectory) {
    void dialog.errorNotification(
      "Wiping the extension data is unavailable: the TestMyCode tools did not report where the exercises folder is.",
      new Error("tmc-langs did not report an exercise directory"),
    )
    return
  }

  if (workspaceManager.activeCourse) {
    dialog.warningNotification(
      "Extension data can't be wiped now because a course workspace is open. \
Please close the workspace and any related files before running this command again.",
      [
        "Close Workspace",
        (): void => {
          vscode.commands.executeCommand("workbench.action.closeFolder")
        },
      ],
    )
    return
  }

  const typed = await dialog.explicitConfirmation(
    `Type DELETE to delete the exercises TestMyCode downloaded to ${projectsDirectory}, log` +
      " out and clear every course and setting TestMyCode has stored. Other files in that" +
      " folder are kept. This cannot be undone.",
    "DELETE",
  )
  if (!typed) {
    return
  }

  Logger.info("Wiping the extension data")
  // Change to Explorer view to avoid instant restart
  await vscode.commands.executeCommand("workbench.files.action.focusFilesExplorer")

  const wipeResult = await runAction(
    dialog,
    {
      key: ActionKeys.global("wipe"),
      label: "Removing extension data",
      feedback: { kind: "notification" },
      whenRunning: "join",
      failure: { failure: "Failed to wipe extension data." },
    },
    (run) =>
      wipeExtensionData(actionContext, projectsDirectory, ({ fraction }) => run.report(fraction)),
  )
  if (wipeResult.err) {
    return
  }

  await authState.set(false)
  await vscode.commands.executeCommand("setContext", "test-my-code:WorkspaceActive", undefined)

  for (const sub of context.subscriptions) {
    try {
      sub.dispose()
    } catch (e) {
      Logger.error(e)
    }
  }

  Logger.info("Extension wipe completed.")
  await vscode.commands.executeCommand("workbench.action.reloadWindow")
}
