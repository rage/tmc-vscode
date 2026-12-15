import { Ok } from "ts-results"
import type * as vscode from "vscode"

import { ActionKeys } from "../../shared/lib"
import * as actions from "../actions"
import type { ReadyActionContext } from "../actions/types"
import { failure } from "../api/withOperation"
import { displayNameOf } from "../api/workspaceManager"
import { closeExerciseEditors } from "../window/exerciseDocuments"
import { runForExercise } from "./runForExercise"

/** Closes an exercise; its files stay, and it opens again from the sidebar. */
export async function closeExercise(
  actionContext: ReadyActionContext,
  resource: vscode.Uri | undefined,
): Promise<void> {
  await runForExercise(
    actionContext,
    resource,
    "Closing the exercise",
    async (exercise) => {
      const result = await actions.closeExercises(actionContext, [exercise.id], exercise.courseId)
      if (result.err) {
        return failure("Could not close the exercise.", result.val)
      }
      await closeExerciseEditors(exercise)
      return Ok.EMPTY
    },
    {
      action: (exercise) => ({
        key: ActionKeys.exerciseFolder(exercise.id),
        operation: "closing",
        label: `Closing ${displayNameOf(exercise)}`,
        feedback: { kind: "statusBar" },
        whenRunning: "join",
      }),
    },
  )
}
