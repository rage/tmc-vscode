import type { Result } from "ts-results"
import { Err, Ok } from "ts-results"

import type { SubmissionSizePanel, SubmissionSizeReport } from "../../../shared/lib"
import { formatBytes } from "../../../shared/lib"
import * as actions from "../../actions"
import type { ReadyActionContext } from "../../actions/types"
import { withOperation } from "../../api/withOperation"
import type { WorkspaceExercise } from "../../api/workspaceManager"
import type { HandlerMap, PanelHost } from "../router"

/** The submission size screen's messages. */
export const submissionSizeHandlers = {
  requestSubmissionSize: {
    requiresReady: true,
    async handle(message, { host, actionContext }): Promise<Result<SubmissionSizeReport, Error>> {
      const exercise = shownExercise(host, actionContext, message.sourcePanel.id)
      if (exercise.err) {
        return exercise
      }
      // Silent: the panel that asked shows the failure.
      return withOperation(
        actionContext.dialog,
        { failure: "Failed to measure the submission.", silent: true },
        () => actions.measureSubmission(actionContext, exercise.val),
      )
    },
  },
  deleteSubmittedPath: {
    requiresReady: true,
    async handle(
      message,
      { host, actionContext },
    ): Promise<Result<"deleted" | "cancelled", Error>> {
      const exercise = shownExercise(host, actionContext, message.sourcePanel.id)
      if (exercise.err) {
        return exercise
      }
      // The webview names an entry the CLI lists now, never a path of its choosing.
      const entry = await actions.submittedEntryOf(actionContext, exercise.val, message.path)
      if (entry.err) {
        return entry
      }
      const { path, isFolder, bytes, fileCount } = entry.val
      const isConfirmed = await actionContext.dialog.confirm(`Delete ${path}?`, {
        confirmLabel: "Delete",
        detail: isFolder
          ? `The folder holds ${fileCount === 1 ? "1 submitted file" : `${fileCount} submitted files`} ` +
            `(${formatBytes(bytes)}). Everything in it is deleted from this computer, also files ` +
            "that are not submitted. This cannot be undone."
          : `The file (${formatBytes(bytes)}) is deleted from this computer. This cannot be undone.`,
      })
      if (!isConfirmed) {
        return Ok("cancelled")
      }
      const deleted = await withOperation(
        actionContext.dialog,
        { failure: `Failed to delete ${path}.`, silent: true },
        () => actions.deleteSubmittedEntry(exercise.val, entry.val),
      )
      return deleted.err ? deleted : Ok("deleted")
    },
  },
} satisfies Partial<HandlerMap>

/** The exercise of the size screen `id`, if `host` still shows it and it is on disk. */
function shownExercise(
  host: PanelHost,
  actionContext: ReadyActionContext,
  id: number,
): Result<WorkspaceExercise, Error> {
  const route = host.route
  const shown: SubmissionSizePanel | undefined =
    route?.type === "SubmissionSize" && route.id === id ? route : undefined
  if (!shown) {
    return Err(new Error("This exercise is no longer shown."))
  }
  const exercise = actionContext.startup.workspaceManager.getExercise(shown.exerciseId)
  return exercise ? Ok(exercise) : Err(new Error("This exercise is no longer downloaded."))
}
