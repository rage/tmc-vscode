import type { Result } from "ts-results"

import type { ExerciseIdentifier } from "../../shared/lib"
import type { WorkspaceExercise } from "../api/workspaceManager"
import { displayNameOf } from "../api/workspaceManager"
import type { ActionRun } from "../ui/actionRegistry"
import { actionRegistry, exerciseOperation } from "../ui/actionRegistry"
import { saveExerciseDocuments } from "../window/exerciseDocuments"
import { forgetExerciseSourceFiles } from "./findExerciseSourceFile"
import { fingerprintStudentFiles, recordKeptCopy } from "./keptCopies"
import type { ReadyActionContext } from "./types"

/**
 * Resets an exercise to its initial state on disk, optionally keeping its current state on the
 * backend first.
 *
 * Rejects as a `BottleneckError` while another operation on the exercise is in flight.
 *
 * @param run The reset action already holding the exercise, as the Reset command starts it
 * before asking; without it the reset starts its own.
 */
export async function resetExercise(
  actionContext: ReadyActionContext,
  id: ExerciseIdentifier,
  exercise: WorkspaceExercise,
  submitFirst: boolean,
  run?: ActionRun,
): Promise<Result<void, Error>> {
  const { langs, keptCopies } = actionContext.startup
  const reset = async (): Promise<Result<void, Error>> => {
    let keptFingerprint: string | undefined
    if (submitFirst) {
      const saved = await saveExerciseDocuments(exercise)
      if (saved.err) {
        return saved
      }
      keptFingerprint = await fingerprintStudentFiles(actionContext, exercise)
    }
    const result = await langs.resetExercise(id, exercise.uri.fsPath, submitFirst)
    forgetExerciseSourceFiles()
    if (result.ok) {
      await keptCopies.record(id, id.kind === "mooc" ? "backup" : "submission", keptFingerprint)
      await recordKeptCopy(actionContext, exercise, "reset")
    }
    return result
  }
  return run
    ? reset()
    : actionRegistry.start(
        exerciseOperation(id, "resetting", `Resetting ${displayNameOf(exercise)}`, {
          kind: "notification",
        }),
        reset,
      )
}
