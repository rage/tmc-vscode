import type * as vscode from "vscode"

import { exerciseMaterialUrl } from "../../shared/lib"
import type { ReadyActionContext } from "../actions/types"
import { openWebLink } from "../utilities"

/**
 * Opens the course material page of the exercise `uri` belongs to, or says there is none, as for
 * a tmc exercise.
 */
export async function openExerciseMaterial(
  actionContext: ReadyActionContext,
  uri: vscode.Uri | undefined,
): Promise<void> {
  const { userData, workspaceManager } = actionContext.startup
  const exercise = uri && workspaceManager.getExerciseContaining(uri)
  const stored = exercise && userData.getExercise(exercise.id)
  const url =
    stored?.ok && stored.val.exercise.kind === "mooc"
      ? exerciseMaterialUrl(stored.val.exercise.data)
      : undefined
  if (url) {
    await openWebLink(url)
  } else {
    void actionContext.dialog.notification("This exercise has no course material page.")
  }
}
