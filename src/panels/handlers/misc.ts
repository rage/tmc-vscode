import type { Result } from "ts-results"
import { Ok } from "ts-results"
import * as vscode from "vscode"

import type { RunnableCommand } from "../../../shared/lib"
import { assertUnreachable } from "../../../shared/lib"
import type { ActionContext } from "../../actions/types"
import { isReady } from "../../actions/types"
import { EXTENSION_ID } from "../../config/constants"
import { actionRegistry } from "../../ui/actionRegistry"
import { Logger, openWebLink } from "../../utilities"
import type { HandlerMap, PanelHost } from "../router"
import { errorDetailsPanel } from "../routes"

/** Messages any screen may send. */
export const miscHandlers = {
  closeSidePanel: {
    requiresReady: false,
    handle(_message, { host }): void {
      host.closeSidePanel()
    },
  },
  openLinkInBrowser: {
    requiresReady: false,
    async handle(message): Promise<void> {
      await openWebLink(message.url)
    },
  },
  webviewError: {
    requiresReady: false,
    handle(message, { host }): void {
      Logger.error(`${host.name} error: ${message.message}`, message.stack ?? "")
    },
  },
  showErrorDetails: {
    requiresReady: false,
    handle(message, { host }): void {
      host.showBeside(errorDetailsPanel(message.detailsId, host.cliFolder))
    },
  },
  revealCliFolder: {
    requiresReady: false,
    async handle(_message, { host }): Promise<void> {
      // The folder comes from the screen the host built, never from the webview.
      const folder = host.route?.type === "ErrorHelp" ? host.route.cliFolder : undefined
      if (folder !== undefined) {
        await vscode.commands.executeCommand("revealFileInOS", vscode.Uri.file(folder))
      }
    },
  },
  requestLogTail: {
    requiresReady: false,
    handle(): Result<string, never> {
      return Ok(Logger.tail())
    },
  },
  cancelAction: {
    requiresReady: false,
    handle(message): void {
      actionRegistry.cancel(message.key)
    },
  },
  runCommand: {
    requiresReady: false,
    // Not awaited: a button is done once its command has started, as a Log In's login screen
    // shows; work the command goes on with shows as its own running action.
    handle(message, { host, actionContext }): void {
      const args = runCommandArguments(message.command, shownExerciseUri(host, actionContext))
      Promise.resolve(vscode.commands.executeCommand(message.command, ...args)).catch(
        (error: unknown) => Logger.error(`${message.command} failed`, error),
      )
    },
  },
} satisfies Partial<HandlerMap>

/** The folder of the exercise `host` shows, if it shows one that is on disk. */
function shownExerciseUri(host: PanelHost, actionContext: ActionContext): vscode.Uri | undefined {
  const route = host.route
  if (
    !isReady(actionContext) ||
    (route?.type !== "ExerciseSubmission" && route?.type !== "SubmissionSize")
  ) {
    return undefined
  }
  return actionContext.startup.workspaceManager.getExercise(route.exerciseId)?.uri
}

/**
 * The arguments the host supplies for a command the webview may run.
 *
 * @param exerciseUri The exercise of the screen the command runs from; without one, an exercise
 * command acts on the active editor's.
 */
function runCommandArguments(
  command: RunnableCommand,
  exerciseUri: vscode.Uri | undefined,
): unknown[] {
  switch (command) {
    case "workbench.action.openSettings":
      return ["testMyCode.logLevel"]
    case "workbench.action.openIssueReporter":
      return [{ extensionId: EXTENSION_ID }]
    case "tmc.showSubmissionSize":
    case "tmc.submitExercise":
      return exerciseUri ? [exerciseUri] : []
    case "tmc.changeTmcDataPath":
    case "tmc.enrollOnCourse":
    case "tmc.logs":
    case "tmc.myCourses":
    case "tmc.openTroubleshooting":
    case "tmc.showAiUseProblem":
    case "tmc.showMoocLogin":
    case "tmc.trustCourseWorkspace":
    case "tmc.viewInitializationErrorHelp":
    case "tmcTreeView.refreshCourses":
    case "workbench.action.restartExtensionHost":
    case "workbench.extensions.action.checkForUpdates":
      return []
    default:
      return assertUnreachable(command)
  }
}
