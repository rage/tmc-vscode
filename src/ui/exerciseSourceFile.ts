import * as vscode from "vscode"

import { findExerciseSourceFile } from "../actions"
import type { ReadyActionContext } from "../actions/types"
import type { WorkspaceExercise } from "../api/workspaceManager"
import { Logger, sleep } from "../utilities"
import { registeredSidebar } from "./sidebar/sidebarView"

/**
 * Opens the exercise's main source file in an editor, and shows it in the Explorer unless
 * `testMyCode.revealOpenedExerciseInExplorer` is off or the TestMyCode sidebar is showing, which
 * the student is working from. Never rejects: opening the exercise does
 * not depend on it, so a file that cannot be shown is only logged.
 *
 * @param mayRevealInExplorer False in a window that has just opened the course workspace, which
 * keeps the view the student had.
 * @returns Whether a file was opened; `false` when the exercise holds no source file.
 */
export async function showExerciseSourceFile(
  actionContext: ReadyActionContext,
  exercise: Pick<WorkspaceExercise, "uri" | "exerciseSlug">,
  mayRevealInExplorer = true,
): Promise<boolean> {
  try {
    const file = await findExerciseSourceFile(actionContext, exercise)
    if (!file) {
      Logger.info(`${exercise.exerciseSlug} has no source file to open`)
      return false
    }
    const uri = vscode.Uri.file(file)
    await vscode.window.showTextDocument(uri, { preview: false, viewColumn: columnOf(uri) })
    if (
      mayRevealInExplorer &&
      !registeredSidebar()?.isVisible &&
      actionContext.settings.getRevealOpenedExerciseInExplorer()
    ) {
      if (vscode.workspace.getWorkspaceFolder(uri)) {
        await revealInExplorer(uri)
      } else {
        // Callers add the exercise folder to the workspace after this returns.
        revealOnceInWorkspace(uri)
      }
    }
    return true
  } catch (e) {
    Logger.warn(`Could not show the source file of ${exercise.exerciseSlug}`, e)
    return false
  }
}

/**
 * Switches to the Explorer with every folder collapsed but the path down to `file`, which is
 * selected; then gives the focus back to the editor.
 */
export async function revealInExplorer(file: vscode.Uri): Promise<void> {
  await vscode.commands.executeCommand("workbench.view.explorer")
  await vscode.commands.executeCommand("workbench.files.action.collapseExplorerFolders")
  try {
    await revealOnceListed(file)
  } finally {
    await vscode.commands.executeCommand("workbench.action.focusActiveEditorGroup")
  }
}

/** Reveals `file` once a workspace folder holding it is added, if that happens soon. */
function revealOnceInWorkspace(file: vscode.Uri): void {
  const stopWaiting = (): void => {
    clearTimeout(timeout)
    subscription.dispose()
  }
  const subscription = vscode.workspace.onDidChangeWorkspaceFolders(() => {
    if (vscode.workspace.getWorkspaceFolder(file)) {
      stopWaiting()
      revealInExplorer(file).catch((e: unknown) => {
        Logger.warn(`Could not reveal ${file.fsPath} in the Explorer`, e)
      })
    }
  })
  const timeout = setTimeout(stopWaiting, WORKSPACE_FOLDER_WAIT_MILLIS)
}

const WORKSPACE_FOLDER_WAIT_MILLIS = 30_000

/**
 * Retries VS Code's `revealInExplorer`, which rejects with "Tree element not found" until the
 * Explorer has rendered a folder just added to the workspace.
 */
async function revealOnceListed(file: vscode.Uri): Promise<void> {
  for (const delayMillis of REVEAL_RETRY_DELAYS_MILLIS) {
    try {
      await vscode.commands.executeCommand("revealInExplorer", file)
      return
    } catch (e) {
      Logger.debug(`Retrying to reveal ${file.fsPath} in the Explorer`, e)
      await sleep(delayMillis)
    }
  }
  await vscode.commands.executeCommand("revealInExplorer", file)
}

const REVEAL_RETRY_DELAYS_MILLIS = [250, 1000]

/** The editor group already showing `uri`, else the first one, which holds the exercise files. */
function columnOf(uri: vscode.Uri): vscode.ViewColumn {
  const showing = vscode.window.tabGroups.all.find((group) =>
    group.tabs.some(
      (tab) => (tab.input as { uri?: vscode.Uri } | undefined)?.uri?.toString() === uri.toString(),
    ),
  )
  return showing?.viewColumn ?? vscode.ViewColumn.One
}
