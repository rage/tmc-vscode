import { Ok } from "ts-results"

import type { ExerciseIdentifier, ExerciseOperation } from "../../../shared/lib"
import type { ActionRun, ActionSpec } from "../../ui/actionRegistry"
import { actionRegistry, exerciseOperation } from "../../ui/actionRegistry"

/** An action a test keeps running until it calls `finish`. */
export interface HeldAction {
  run: ActionRun
  finish: () => Promise<void>
}

/** Starts `spec` in the shared registry and keeps it running until `finish`. */
export function holdAction(spec: ActionSpec): HeldAction {
  const done = Promise.withResolvers<void>()
  let started: ActionRun | undefined
  const outcome = actionRegistry.start(spec, async (run) => {
    started = run
    await done.promise
    return Ok.EMPTY
  })
  if (!started) {
    throw new Error(`${spec.key} did not start`)
  }
  return {
    run: started,
    finish: async () => {
      done.resolve()
      await outcome
    },
  }
}

/** Keeps `operation` running on `exerciseId` until `finish`, as another command would. */
export function holdExercise(
  exerciseId: ExerciseIdentifier,
  operation: ExerciseOperation = "testing",
): HeldAction {
  return holdAction(
    exerciseOperation(exerciseId, operation, `Holding ${operation}`, { kind: "statusBar" }),
  )
}

/** The labels of the actions running now, the one started last at the end. */
export function runningLabels(): string[] {
  return actionRegistry.running.map(({ label }) => label)
}
