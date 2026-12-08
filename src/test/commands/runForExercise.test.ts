import { Err, Ok } from "ts-results"
import { vi } from "vitest"
import * as vscode from "vscode"

import type { ReadyActionContext } from "../../actions/types"
import { failure } from "../../api/withOperation"
import type WorkspaceManager from "../../api/workspaceManager"
import type { WorkspaceExercise } from "../../api/workspaceManager"
import { ExerciseStatus } from "../../api/workspaceManager"
import { runForExercise } from "../../commands/runForExercise"
import { BottleneckError } from "../../errors"
import { idOfMoocCourse, idOfMoocExercise } from "../fixtures/identifiers"
import { createMockActionContext } from "../mocks/actionContext"

suite("Exercise command runner", function () {
  const uri = vscode.Uri.file("/workspace/mooc/course/ex-1")
  const exercise: WorkspaceExercise = {
    id: idOfMoocExercise("mooc-ex-uuid"),
    courseId: idOfMoocCourse("mooc-course-uuid"),
    backend: "mooc",
    courseSlug: "mooc-course",
    exerciseSlug: "ex-1",
    status: ExerciseStatus.Open,
    uri,
  }

  let stubContext: ReadyActionContext

  function actionContext(): ReadyActionContext {
    return {
      ...stubContext,
      startup: {
        ...stubContext.startup,
        workspaceManager: {
          get activeExercise() {
            return exercise
          },
          getExerciseContaining: () => exercise,
        } as unknown as WorkspaceManager,
      },
    }
  }

  beforeEach(function () {
    stubContext = createMockActionContext()
  })

  test("runs the body against the active exercise when no resource is given", async function () {
    const body = vi.fn(async () => Ok("done"))

    const result = await runForExercise(actionContext(), undefined, "Testing the exercise", body)

    expect(body).toHaveBeenCalledExactlyOnceWith(exercise, undefined)
    expect(result.val).toBe("done")
  })

  test("reports the missing target and skips the body when nothing resolves", async function () {
    const body = vi.fn(async () => Ok.EMPTY)
    const context = {
      ...stubContext,
      startup: {
        ...stubContext.startup,
        workspaceManager: {
          get activeExercise() {
            return undefined
          },
          getExerciseContaining: () => undefined,
        } as unknown as WorkspaceManager,
      },
    }

    const result = await runForExercise(context, undefined, "Testing the exercise", body)

    expect(body).not.toHaveBeenCalled()
    expect(result.err).toBe(true)
    expect(stubContext.dialog.errorNotification).toHaveBeenCalledExactlyOnceWith(
      "Open a file of an exercise first.",
    )

    await runForExercise(context, vscode.Uri.file("/elsewhere/notes.txt"), "Testing", body)

    expect(stubContext.dialog.errorNotification).toHaveBeenLastCalledWith(
      "notes.txt is not part of a course exercise.",
    )
  })

  test("leads with the sentence the body chose, keeping the cause as the detail", async function () {
    const cause = new Error("langs exited with 1")

    await runForExercise(actionContext(), uri, "Resetting the exercise", async () =>
      failure("Could not reset the exercise.", cause),
    )

    expect(stubContext.dialog.reportError).toHaveBeenCalledExactlyOnceWith(
      "Could not reset the exercise.",
      cause,
    )
  })

  test("names the operation when the failure carries no sentence of its own", async function () {
    const speechless = new Error("")

    await runForExercise(actionContext(), uri, "Resetting the exercise", async () =>
      Err(speechless),
    )

    expect(stubContext.dialog.reportError).toHaveBeenCalledExactlyOnceWith(
      "Resetting the exercise failed.",
      speechless,
    )
  })

  test("shows a busy rejection once, as information rather than an error", async function () {
    await runForExercise(actionContext(), uri, "Submitting the exercise", async () =>
      Err(new BottleneckError("Already submitting.")),
    )

    expect(stubContext.dialog.notification).toHaveBeenCalledExactlyOnceWith("Already submitting.")
    expect(stubContext.dialog.errorNotification).not.toHaveBeenCalled()
    expect(stubContext.dialog.reportError).not.toHaveBeenCalled()
  })

  test("shows a busy rejection as information even when the body gave it a headline", async function () {
    await runForExercise(actionContext(), uri, "Submitting the exercise", async () =>
      failure("Exercise submission failed.", new BottleneckError("Already submitting.")),
    )

    expect(stubContext.dialog.notification).toHaveBeenCalledExactlyOnceWith("Already submitting.")
    expect(stubContext.dialog.errorNotification).not.toHaveBeenCalled()
    expect(stubContext.dialog.reportError).not.toHaveBeenCalled()
  })
})
