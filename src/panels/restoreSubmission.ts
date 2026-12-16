import type { Result } from "ts-results"
import { Err, Ok } from "ts-results"

import type { SubmissionKind } from "../../shared/langsSchema"
import type { RestoreOutcome } from "../../shared/lib"
import type { OldSubmission } from "../actions"
import { checkAiUse, restoreOldSubmission } from "../actions"
import type { ReadyActionContext } from "../actions/types"
import type { WorkspaceExercise } from "../api/workspaceManager"
import { displayNameOf } from "../api/workspaceManager"
import type { ActionRun } from "../ui/actionRegistry"
import { actionRegistry, exerciseOperation, resultsScreenOf } from "../ui/actionRegistry"
import { confirmSubmitBeforeDestructiveAction } from "../window/confirmSubmitBeforeDestructiveAction"
import { revertExerciseDocuments } from "../window/exerciseDocuments"

const KIND_NOUNS: Record<SubmissionKind, string> = {
  submission: "submission",
  paste: "help request",
  backup: "backup",
  unrecognized: "copy",
}

/**
 * Restores `submission` over the exercise once the student confirms it in a modal, which also
 * asks whether to keep the current code on the backend first.
 *
 * Reports nothing itself: the History that asked shows the outcome and any failure.
 *
 * @param onConfirmed Called once the student has confirmed, as the restore begins.
 */
export async function restoreSubmission(
  actionContext: ReadyActionContext,
  exercise: WorkspaceExercise,
  submission: OldSubmission,
  onConfirmed: () => void = () => {},
): Promise<Result<RestoreOutcome, Error>> {
  // Started before the kept-copy check, which runs the CLI ahead of the modal.
  const spec = exerciseOperation(exercise.id, "restoring", `Checking ${displayNameOf(exercise)}`, {
    kind: "screen",
    screen: resultsScreenOf(exercise),
  })
  return actionRegistry.start(spec, (run) =>
    restoreIn(actionContext, exercise, submission, onConfirmed, run),
  )
}

async function restoreIn(
  actionContext: ReadyActionContext,
  exercise: WorkspaceExercise,
  submission: OldSubmission,
  onConfirmed: () => void,
  run: ActionRun,
): Promise<Result<RestoreOutcome, Error>> {
  const { id } = exercise
  const noun = KIND_NOUNS[submission.kind]
  const submitFirst = await confirmSubmitBeforeDestructiveAction(
    actionContext,
    exercise,
    {
      message: `Restore this ${noun} of ${displayNameOf(exercise)}?`,
      replacement: `the ${noun}`,
      verb: "Restore",
      backend: id.kind,
    },
    run,
  )
  if (submitFirst === undefined) {
    return Ok("cancelled")
  }
  onConfirmed()
  run.relabel(`Restoring a ${noun} of ${displayNameOf(exercise)}`)
  if (submitFirst) {
    // The student presses Restore again once trusted, so nothing is held back to retry.
    const untrusted = actionContext.startup.trustGate.refusal()
    if (untrusted) {
      return Err(untrusted)
    }
    const allowed = await checkAiUse(actionContext, exercise)
    if (allowed.err) {
      return allowed
    }
  }
  const restored = await restoreOldSubmission(
    actionContext,
    exercise,
    submission.target,
    submitFirst,
    run,
  )
  if (restored.err) {
    return restored
  }
  if (restored.val === "nothing-to-download") {
    // Only an exercise type with no files at all has none, so never a tmc exercise.
    return Ok("nothingToDownload")
  }
  await revertExerciseDocuments(exercise)
  return Ok("restored")
}
