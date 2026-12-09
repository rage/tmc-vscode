import { Ok } from "ts-results"
import type * as vscode from "vscode"

import { checkAiUse, resetExercise as resetExerciseAction, storedExerciseOf } from "../actions"
import type { ReadyActionContext } from "../actions/types"
import { failure } from "../api/withOperation"
import { exerciseOperation } from "../ui/actionRegistry"
import {
  confirmSubmitBeforeDestructiveAction,
  keepingVerb,
} from "../window/confirmSubmitBeforeDestructiveAction"
import { revertExerciseDocuments } from "../window/exerciseDocuments"
import { checkTrustRetrying, runForExercise } from "./runForExercise"

/**
 * Resets an exercise to its initial state, optionally keeping its current state on the backend
 * beforehand.
 *
 * @param resource An exercise file or folder; the active editor's exercise when omitted.
 */
export async function resetExercise(
  actionContext: ReadyActionContext,
  resource: vscode.Uri | undefined,
): Promise<void> {
  const { dialog } = actionContext
  await runForExercise(
    actionContext,
    resource,
    "Resetting the exercise",
    async (exercise, run) => {
      if (!run) {
        return Ok.EMPTY
      }
      const stored = storedExerciseOf(actionContext, exercise)
      if (stored.err) {
        return failure(`Missing exercise data for ${exercise.exerciseSlug}.`, stored.val)
      }

      const { id } = exercise
      const submitFirst = await confirmSubmitBeforeDestructiveAction(
        actionContext,
        exercise,
        {
          message: `Reset ${exercise.exerciseSlug}?`,
          replacement: "the exercise template",
          verb: "Reset",
          backend: id.kind,
        },
        run,
      )
      if (submitFirst === undefined) {
        return Ok.EMPTY
      }
      if (submitFirst) {
        const trusted = checkTrustRetrying(actionContext, "tmc.resetExercise", exercise)
        if (trusted.err) {
          return trusted
        }
      }
      run.relabel(
        submitFirst
          ? `${keepingVerb(id.kind)} and resetting ${exercise.exerciseSlug}`
          : `Resetting ${exercise.exerciseSlug}`,
      )
      if (submitFirst) {
        const allowed = await checkAiUse(actionContext, exercise)
        if (allowed.err) {
          return allowed
        }
      }
      const reset = await resetExerciseAction(actionContext, id, exercise, submitFirst, run)
      if (reset.err) {
        return failure("Could not reset the exercise.", reset.val)
      }
      await revertExerciseDocuments(exercise)
      dialog.statusMessage(`Reset ${exercise.exerciseSlug}.`)
      return Ok.EMPTY
    },
    {
      // Before the files are checked for a kept copy, which runs the CLI before the modal.
      action: (exercise) =>
        exerciseOperation(exercise.id, "resetting", `Checking ${exercise.exerciseSlug}`, {
          kind: "notification",
        }),
    },
  )
}
