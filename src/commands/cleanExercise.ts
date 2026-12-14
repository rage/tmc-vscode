import type * as vscode from "vscode"

import { cleanExercise as cleanExerciseAction } from "../actions"
import type { ReadyActionContext } from "../actions/types"
import { failure } from "../api/withOperation"
import { displayNameOf } from "../api/workspaceManager"
import { exerciseOperation } from "../ui/actionRegistry"
import { runForExercise } from "./runForExercise"

/**
 * Removes language specific meta files from exercise directory. Refused while another operation
 * runs on the exercise: cleaning runs its build tool over the same files.
 */
export async function cleanExercise(
  actionContext: ReadyActionContext,
  resource: vscode.Uri | undefined,
): Promise<void> {
  await runForExercise(
    actionContext,
    resource,
    "Cleaning the exercise",
    async (exercise) => {
      const result = await cleanExerciseAction(actionContext, exercise)
      if (result.err) {
        return failure("Could not clean the exercise.", result.val)
      }
      actionContext.dialog.statusMessage(`Cleaned ${displayNameOf(exercise)}.`)
      return result
    },
    {
      trustedCommand: "tmc.cleanExercise",
      action: (exercise) =>
        exerciseOperation(
          exercise.id,
          "cleaning",
          `Deleting the generated files of ${displayNameOf(exercise)}`,
          { kind: "notification" },
        ),
    },
  )
}
