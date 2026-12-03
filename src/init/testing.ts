import type * as vscode from "vscode"

import type { ReadyActionContext } from "../actions/types"
import { CheckstyleDiagnostics } from "../testing/checkstyleDiagnostics"
import { ExerciseTestController } from "../testing/exerciseTestController"

/**
 * Sets up the reporting of local test runs for the rest of the activation: the test
 * controller and the code quality diagnostics.
 *
 * @returns the controller, which `tmc.testExercise` runs tests through.
 */
export function registerTesting(
  context: vscode.ExtensionContext,
  actionContext: ReadyActionContext,
): ExerciseTestController {
  const { workspaceManager } = actionContext.startup
  const diagnostics = new CheckstyleDiagnostics()
  const controller = new ExerciseTestController(actionContext, diagnostics)
  const syncExercises = (): void => controller.syncExercises()
  context.subscriptions.push(
    diagnostics,
    controller,
    workspaceManager.onDidChangeExercises(syncExercises),
  )
  return controller
}
