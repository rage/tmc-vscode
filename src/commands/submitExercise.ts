import type { Result } from "ts-results"
import { Ok } from "ts-results"
import * as vscode from "vscode"

import * as actions from "../actions"
import type { ReadyActionContext } from "../actions/types"
import type { Warned } from "../api/withOperation"
import { failure, reportFailureIn } from "../api/withOperation"
import type { WorkspaceExercise } from "../api/workspaceManager"
import { isSubmitRefusal } from "../errors"
import { submissionViews } from "../ui/submissionViews"
import { runForExercise } from "./runForExercise"

/** What the student said to a question asked before submitting, if one was asked. */
type Confirmation = "unasked" | "confirmed" | "declined"

/** Asks before the exercise's last try. */
async function confirmLastTry(
  actionContext: ReadyActionContext,
  exercise: WorkspaceExercise,
): Promise<Confirmation> {
  const stored = actionContext.startup.userData.getExercise(exercise.id)
  if (
    !stored.ok ||
    stored.val.exercise.kind !== "mooc" ||
    stored.val.exercise.data.triesLeft !== 1
  ) {
    return "unasked"
  }
  const isConfirmed = await actionContext.dialog.confirm(
    `This is your last try on ${exercise.exerciseSlug}. Submit?`,
    {
      confirmLabel: "Submit",
      detail:
        "Its score is final after this submission. Run Tests checks your code without using a try.",
    },
  )
  return isConfirmed ? "confirmed" : "declined"
}

/**
 * Warns when student files the exercise was given are gone, which usually fails the tests.
 * `declined` also when the student chose to reset instead.
 */
async function confirmMissingFiles(
  actionContext: ReadyActionContext,
  exercise: WorkspaceExercise,
): Promise<Confirmation> {
  const missing = await actions.findMissingStudentFiles(actionContext, exercise)
  if (missing.length === 0) {
    return "unasked"
  }
  const what = missing.length === 1 ? `${missing[0]} is` : `${missing.length} files are`
  const choice = await actionContext.dialog.choose(
    `${what} missing from ${exercise.exerciseSlug}. Submit anyway?`,
    {
      detail:
        (missing.length === 1 ? "" : `Missing: ${missing.join(", ")}. `) +
        "The tests are likely to fail, and on an exercise with limited tries the submission " +
        "uses one. Reset Exercise brings back the template.",
    },
    ["Reset Exercise…", "reset"],
    ["Submit Anyway", "submit"],
  )
  if (choice === "reset") {
    await vscode.commands.executeCommand("tmc.resetExercise", exercise.uri)
  }
  return choice === "submit" ? "confirmed" : "declined"
}

function refusedOrFailed(
  actionContext: ReadyActionContext,
  exercise: WorkspaceExercise,
  error: Error,
): Result<Warned, Error> {
  if (isSubmitRefusal(error)) {
    const shownIn = submissionViews.failureSink(exercise.id)
    reportFailureIn(actionContext.dialog, shownIn, "Exercise submission failed.", error)
    return Ok({ warnings: [] })
  }
  return failure("Exercise submission failed.", error)
}

export async function submitExercise(
  actionContext: ReadyActionContext,
  resource: vscode.Uri | undefined,
): Promise<Result<Warned, Error>> {
  return runForExercise(
    actionContext,
    resource,
    "Submitting the exercise",
    async (exercise) => {
      const allowed = await actions.checkCanSubmit(actionContext, exercise)
      if (allowed.err) {
        return refusedOrFailed(actionContext, exercise, allowed.val)
      }
      const missingFiles = await confirmMissingFiles(actionContext, exercise)
      if (missingFiles === "declined") {
        return Ok({ warnings: [] })
      }
      const lastTry = await confirmLastTry(actionContext, exercise)
      if (lastTry === "declined") {
        return Ok({ warnings: [] })
      }
      // While a question waited for the student, a setting could have turned AI back on.
      const isAnswered = missingFiles === "confirmed" || lastTry === "confirmed"
      const result = await actions.submitExercise(
        actionContext,
        exercise,
        isAnswered ? undefined : allowed.val,
      )
      return result.err ? refusedOrFailed(actionContext, exercise, result.val) : result
    },
    {
      trustedCommand: "tmc.submitExercise",
      shownIn: (exercise) => submissionViews.failureSink(exercise.id),
      retryOffer: (exercise) => ({
        message: `The course workspace is trusted now. Submit ${exercise.exerciseSlug}?`,
        action: "Submit",
        expiredMessage:
          `That offer to submit ${exercise.exerciseSlug} has expired, so nothing was sent. ` +
          "Submit it again to send your code as it is now.",
      }),
    },
  )
}
