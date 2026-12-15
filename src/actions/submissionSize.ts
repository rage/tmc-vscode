import type { Result } from "ts-results"
import { Err, Ok } from "ts-results"
import * as vscode from "vscode"

import type {
  SubmissionSizeEntry,
  SubmissionSizePanel,
  SubmissionSizeReport,
} from "../../shared/lib"
import { findSubmissionSizeEntry, LocalCourseExercise, toError } from "../../shared/lib"
import type { WorkspaceExercise } from "../api/workspaceManager"
import { displayNameOf } from "../api/workspaceManager"
import { nextPanelId } from "../panels/routes"
import { submissionSizeScreens } from "../ui/submissionSizeScreens"
import { storedExerciseOf } from "./storedExercise"
import type { ReadyActionContext } from "./types"

/** What submitting `exercise` would send, measured as the submission size limit counts it. */
export async function measureSubmission(
  actionContext: ReadyActionContext,
  exercise: WorkspaceExercise,
): Promise<Result<SubmissionSizeReport, Error>> {
  return actionContext.startup.langs.getSubmissionSize(exercise.uri.fsPath)
}

/**
 * Opens the submission size screen of `exercise`, focused beside the code.
 *
 * @param isSubmitBlocked A submit was stopped for being over the limit.
 */
export function showSubmissionSize(
  actionContext: ReadyActionContext,
  exercise: WorkspaceExercise,
  isSubmitBlocked: boolean,
): void {
  const stored = storedExerciseOf(actionContext, exercise)
  const panel: SubmissionSizePanel = {
    id: nextPanelId(),
    type: "SubmissionSize",
    exerciseId: exercise.id,
    exerciseName: stored.ok
      ? LocalCourseExercise.getDisplayName(stored.val.course, stored.val.exercise)
      : displayNameOf(exercise),
    isSubmitBlocked,
  }
  submissionSizeScreens.open(panel)
}

/**
 * The submitted file or folder of `exercise` at `path`, as measured now. Errs when the path is
 * not, or no longer, one of them; never names the exercise folder itself.
 */
export async function submittedEntryOf(
  actionContext: ReadyActionContext,
  exercise: WorkspaceExercise,
  path: string,
): Promise<Result<SubmissionSizeEntry, Error>> {
  const measured = await measureSubmission(actionContext, exercise)
  if (measured.err) {
    return measured
  }
  const entry = path === "" ? undefined : findSubmissionSizeEntry(measured.val.root, path)
  return entry ? Ok(entry) : Err(new Error(`${path} is no longer among the files submitted.`))
}

/**
 * Deletes `entry`, a submitted file or folder of `exercise` from {@link submittedEntryOf}, from
 * disk. A folder goes with everything in it, also files that are not submitted.
 */
export async function deleteSubmittedEntry(
  exercise: WorkspaceExercise,
  entry: SubmissionSizeEntry,
): Promise<Result<void, Error>> {
  try {
    await vscode.workspace.fs.delete(vscode.Uri.joinPath(exercise.uri, ...entry.path.split("/")), {
      recursive: true,
      useTrash: false,
    })
    return Ok.EMPTY
  } catch (error) {
    return Err(toError(error))
  }
}
