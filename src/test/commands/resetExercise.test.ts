import { Err, Ok } from "ts-results"
import { vi } from "vitest"
import * as vscode from "vscode"

import type { ActionContext, ReadyActionContext } from "../../actions/types"
import type { AiUseGate } from "../../api/aiUseGate"
import type Langs from "../../api/langs"
import type WorkspaceManager from "../../api/workspaceManager"
import type { WorkspaceExercise } from "../../api/workspaceManager"
import { ExerciseStatus } from "../../api/workspaceManager"
import { resetExercise } from "../../commands/resetExercise"
import type { UserData } from "../../config/userdata"
import { AiUseRefusedError } from "../../errors"
import { actionRegistry } from "../../ui/actionRegistry"
import { revertExerciseDocuments, saveExerciseDocuments } from "../../window/exerciseDocuments"
import { idOfMoocCourse, idOfMoocExercise } from "../fixtures/identifiers"
import { createMockActionContext } from "../mocks/actionContext"
import { createDialogMock } from "../mocks/dialog"
import { holdExercise, runningLabels } from "../support/actions"

vi.mock("../../window/exerciseDocuments", () => ({
  revertExerciseDocuments: vi.fn(async () => {}),
  saveExerciseDocuments: vi.fn(async () => Ok.EMPTY),
}))

suite("Reset exercise command", function () {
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

  let reset: ReturnType<typeof vi.fn>
  let notification: ReturnType<typeof vi.fn>
  let prompts: { message: string; labels: string[] }[]

  /**
   * @param answer The button to press in the confirmation; `undefined` cancels it.
   * @param refusal What the AI use gate answers with.
   */
  function actionContext(answer: string | undefined, refusal?: Error): ReadyActionContext {
    const base = createMockActionContext()
    reset = vi.fn(async () => Ok.EMPTY)
    notification = vi.fn()
    prompts = []
    const dialog = Object.assign(createDialogMock()[0], {
      choose: vi.fn(async (message: string, _options: unknown, ...choices: [string, unknown][]) => {
        prompts.push({ message, labels: choices.map(([label]) => label) })
        return choices.find(([label]) => label === answer)?.[1]
      }),
      notification,
    }) as unknown as ActionContext["dialog"]

    return {
      ...base,
      dialog,
      startup: {
        ...base.startup,
        aiUseGate: { refusal: async () => refusal } as unknown as AiUseGate,
        langs: { resetExercise: reset } as unknown as Langs,
        userData: {
          getExercise: () => Ok({}),
          getCourse: () => Ok({}),
        } as unknown as UserData,
        workspaceManager: {
          get activeExercise() {
            return exercise
          },
          getExerciseContaining: () => exercise,
        } as unknown as WorkspaceManager,
      },
    }
  }

  test("asks once, naming the exercise, whether to submit before resetting", async function () {
    await resetExercise(actionContext("Reset Without Backup"), uri)

    expect(prompts).toEqual([
      { message: "Reset ex-1?", labels: ["Back Up and Reset", "Reset Without Backup"] },
    ])
    expect(reset).toHaveBeenCalledExactlyOnceWith(
      { kind: "mooc", data: { moocExerciseId: "mooc-ex-uuid" } },
      uri.fsPath,
      false,
    )
  })

  test("submits first when asked to, saving the exercise's editors before", async function () {
    await resetExercise(actionContext("Back Up and Reset"), uri)

    expect(reset).toHaveBeenCalledExactlyOnceWith(expect.anything(), uri.fsPath, true)
    expect(saveExerciseDocuments).toHaveBeenCalledExactlyOnceWith(exercise)
  })

  test("reverts the reset exercise's editors, not the active one's", async function () {
    await resetExercise(actionContext("Reset Without Backup"), uri)

    expect(saveExerciseDocuments).not.toHaveBeenCalled()
    expect(revertExerciseDocuments).toHaveBeenCalledExactlyOnceWith(exercise)
  })

  test("reverts no editor when the reset fails", async function () {
    const context = actionContext("Reset Without Backup")
    reset.mockResolvedValue(Err(new Error("disk full")))

    await resetExercise(context, uri)

    expect(revertExerciseDocuments).not.toHaveBeenCalled()
  })

  test("resets nothing when submitting first is refused while AI may be on", async function () {
    const context = actionContext("Back Up and Reset", new AiUseRefusedError("AI must be off."))

    await resetExercise(context, uri)

    expect(reset).not.toHaveBeenCalled()
    expect(context.dialog.warningNotification).toHaveBeenCalledExactlyOnceWith("AI must be off.")
  })

  test("resets without submitting while AI may be on", async function () {
    await resetExercise(
      actionContext("Reset Without Backup", new AiUseRefusedError("AI must be off.")),
      uri,
    )

    expect(reset).toHaveBeenCalledExactlyOnceWith(expect.anything(), uri.fsPath, false)
  })

  test("shows the reset from the click and says in the status bar when done", async function () {
    const context = actionContext("Reset Without Backup")

    const resetting = resetExercise(context, uri)

    expect(actionRegistry.running).toMatchObject([
      { label: "Checking ex-1", operation: "resetting", feedback: { kind: "notification" } },
    ])
    await resetting
    expect(context.dialog.statusMessage).toHaveBeenCalledExactlyOnceWith("Reset ex-1.")
  })

  test("checks the code before asking, and AI use under the reset's label", async function () {
    const context = actionContext("Back Up and Reset")
    let labelDuringAiCheck: string | undefined
    context.startup.aiUseGate = {
      refusal: async () => {
        labelDuringAiCheck = runningLabels()[0]
        return undefined
      },
    } as unknown as AiUseGate

    await resetExercise(context, uri)

    expect(labelDuringAiCheck).toBe("Backing up and resetting ex-1")
  })

  test("resets nothing when the confirmation is cancelled", async function () {
    await resetExercise(actionContext(undefined), uri)

    expect(reset).not.toHaveBeenCalled()
  })

  test("refuses to reset while a submission of the same exercise is in flight", async function () {
    const submission = holdExercise(idOfMoocExercise("mooc-ex-uuid"), "submitting")
    try {
      await resetExercise(actionContext("Back Up and Reset"), uri)
    } finally {
      await submission.finish()
    }

    expect(reset).not.toHaveBeenCalled()
    expect(notification).toHaveBeenCalledExactlyOnceWith(
      "A submission for this exercise is already in progress.",
    )
  })
})
