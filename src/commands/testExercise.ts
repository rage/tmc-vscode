import { Err } from "ts-results"
import type * as vscode from "vscode"

import { ActionKeys } from "../../shared/lib"
import type { ReadyActionContext } from "../actions/types"
import { displayNameOf } from "../api/workspaceManager"
import type { ExerciseTestController } from "../testing/exerciseTestController"
import { runForExercise } from "./runForExercise"

/**
 * Runs an exercise's tests through the test controller, so the results land in Test Results.
 *
 * @param controller `undefined` when activation set up no local testing.
 */
export async function testExercise(
  actionContext: ReadyActionContext,
  controller: ExerciseTestController | undefined,
  resource: vscode.Uri | undefined,
): Promise<void> {
  await runForExercise(
    actionContext,
    resource,
    "Testing the exercise",
    async (exercise) =>
      controller
        ? controller.runExercise(exercise)
        : Err(new Error("Local testing is not available.")),
    {
      needsCourseWorkspace: true,
      // The AI check before the test run exists can write settings; the run holds the exercise.
      action: (exercise) => ({
        key: ActionKeys.testRequest(exercise.id),
        label: `Testing ${displayNameOf(exercise)}`,
        feedback: { kind: "statusBar" },
        screen: { kind: "testResults" },
        whenRunning: "join",
      }),
    },
  )
}
