import { Err, Ok } from "ts-results"
import { vi } from "vitest"
import * as vscode from "vscode"

import { makeMoocKind } from "../../../shared/lib"
import * as actions from "../../actions"
import type { ReadyActionContext } from "../../actions/types"
import type WorkspaceManager from "../../api/workspaceManager"
import type { WorkspaceExercise } from "../../api/workspaceManager"
import { ExerciseStatus } from "../../api/workspaceManager"
import { submitExercise } from "../../commands/submitExercise"
import type { UserData } from "../../config/userdata"
import {
  AiUseRefusedError,
  DeadlinePassedError,
  OutOfTriesError,
  presentationFor,
  WorkspaceUntrustedError,
} from "../../errors"
import type { ExerciseFailure } from "../../ui/submissionViews"
import { submissionViews } from "../../ui/submissionViews"
import { moocCourseExercise } from "../fixtures/courses"
import { idOfMoocCourse, idOfMoocExercise } from "../fixtures/identifiers"
import { createMockActionContext } from "../mocks/actionContext"
import { createDialogMock } from "../mocks/dialog"
import { runningLabels } from "../support/actions"
import { restrictedTrustGate } from "../support/trustGate"

vi.mock("../../actions", () => ({
  checkCanSubmit: vi.fn(),
  findMissingStudentFiles: vi.fn(async () => []),
  submitExercise: vi.fn(async () => Ok.EMPTY),
}))

const uri = vscode.Uri.file("/workspace/mooc/mooc-course/ex-1")
const exercise: WorkspaceExercise = {
  id: idOfMoocExercise("mooc-ex-uuid"),
  courseId: idOfMoocCourse("mooc-course-uuid"),
  backend: "mooc",
  courseSlug: "mooc-course",
  exerciseSlug: "ex-1",
  status: ExerciseStatus.Open,
  uri,
}

function contextWith(
  resolved: WorkspaceExercise | undefined,
  triesLeft?: number,
): ReadyActionContext {
  const [dialog] = createDialogMock()
  const workspaceManager = {
    get activeExercise() {
      return resolved
    },
    getExerciseContaining: () => resolved,
  } as unknown as WorkspaceManager
  const stored = makeMoocKind(
    moocCourseExercise({ id: "mooc-ex-uuid", name: "ex-1", maxTries: 3, triesLeft }),
  )
  const userData = {
    getExercise: () =>
      triesLeft === undefined ? Err(new Error("none")) : Ok({ exercise: stored }),
  } as unknown as UserData
  return { ...createMockActionContext({ startup: { workspaceManager, userData } }), dialog }
}

/** Stands for what `checkCanSubmit` found, which the command only passes on. */
const READY = { ready: true } as unknown as actions.SubmitReady

suite("Submit exercise command", function () {
  beforeEach(function () {
    vi.mocked(actions.findMissingStudentFiles).mockResolvedValue([])
    vi.mocked(actions.checkCanSubmit).mockResolvedValue(Ok(READY))
    vi.mocked(actions.submitExercise).mockResolvedValue(Ok({ warnings: [] }))
  })

  test("submits the exercise the resource resolves to, and says it succeeded", async function () {
    const context = contextWith(exercise)

    const result = await submitExercise(context, uri)

    expect(actions.submitExercise).toHaveBeenCalledExactlyOnceWith(context, exercise, {
      checked: READY,
      run: expect.anything(),
    })
    expect(actions.checkCanSubmit).toHaveBeenCalledOnce()
    expect(result.ok).toBe(true)
  })

  test("asks before the last try, and submits nothing when declined", async function () {
    const context = contextWith(exercise, 1)
    vi.mocked(context.dialog.confirm).mockResolvedValue(false)

    const result = await submitExercise(context, uri)

    expect(result.ok).toBe(true)
    expect(context.dialog.confirm).toHaveBeenCalledWith(
      "This is your last try on ex-1. Submit?",
      expect.objectContaining({ confirmLabel: "Submit" }),
    )
    expect(actions.submitExercise).not.toHaveBeenCalled()
  })

  test("submits on the last try once the student agrees, and does not ask with more left", async function () {
    const lastTry = contextWith(exercise, 1)
    await submitExercise(lastTry, uri)
    // The answer took the student a while, so the submit checks again.
    expect(actions.checkCanSubmit).toHaveBeenCalledTimes(2)
    expect(actions.submitExercise).toHaveBeenCalledExactlyOnceWith(lastTry, exercise, {
      checked: READY,
      run: expect.anything(),
    })

    const moreLeft = contextWith(exercise, 2)
    await submitExercise(moreLeft, uri)
    expect(moreLeft.dialog.confirm).not.toHaveBeenCalled()
  })

  test("shows the checks as a job, and refuses a second click while they run", async function () {
    const checks = Promise.withResolvers<void>()
    vi.mocked(actions.checkCanSubmit).mockImplementationOnce(async () => {
      await checks.promise
      return Ok(READY)
    })
    const context = contextWith(exercise)

    const first = submitExercise(context, uri)
    await vi.waitFor(() => expect(actions.checkCanSubmit).toHaveBeenCalledOnce())
    expect(runningLabels()).toEqual(["Checking ex-1 before submitting"])
    const second = await submitExercise(context, uri)
    checks.resolve()
    await first

    expect(second.err).toBe(true)
    expect(actions.checkCanSubmit).toHaveBeenCalledOnce()
    expect(context.dialog.notification).toHaveBeenCalledExactlyOnceWith(
      "A submission for this exercise is already in progress.",
    )
    expect(actions.submitExercise).toHaveBeenCalledOnce()
  })

  test("refuses for AI assistance before asking about the last try", async function () {
    const refused = new AiUseRefusedError("Turn off AI assistance before you submit.")
    vi.mocked(actions.checkCanSubmit).mockResolvedValue(Err(refused))
    const context = contextWith(exercise, 1)

    const result = await submitExercise(context, uri)

    expect(context.dialog.confirm).not.toHaveBeenCalled()
    expect(actions.submitExercise).not.toHaveBeenCalled()
    expect(result.err).toBe(true)
    expect(context.dialog.warningNotification).toHaveBeenCalledWith(refused.message)
  })

  test("tells of a passed deadline before asking about the last try", async function () {
    const refusal = new DeadlinePassedError("The deadline of ex-1 has passed.")
    vi.mocked(actions.checkCanSubmit).mockResolvedValue(Err(refusal))
    const context = contextWith(exercise, 1)

    const result = await submitExercise(context, uri)

    expect(result.ok).toBe(true)
    expect(context.dialog.confirm).not.toHaveBeenCalled()
    expect(actions.submitExercise).not.toHaveBeenCalled()
    expect(context.dialog.reportError).toHaveBeenCalledExactlyOnceWith(
      "Exercise submission failed.",
      refusal,
    )
  })

  test("tells of no tries left as the refusal it is, which the dialog words as a warning", async function () {
    const refusal = new OutOfTriesError(
      "You have no tries left on ex-1, so its 2/3 points are final.",
    )
    vi.mocked(actions.submitExercise).mockResolvedValue(Err(refusal))
    const context = contextWith(exercise)

    await submitExercise(context, uri)

    expect(context.dialog.reportError).toHaveBeenCalledExactlyOnceWith(
      "Exercise submission failed.",
      refusal,
    )
    expect(presentationFor(refusal).isHeldBack).toBe(true)
    expect(context.dialog.errorNotification).not.toHaveBeenCalled()
  })

  test("with the exercise's results screen on screen, a refusal shows there alone", async function () {
    const refusal = new DeadlinePassedError("The deadline of ex-1 has passed.")
    vi.mocked(actions.checkCanSubmit).mockResolvedValue(Err(refusal))
    const context = contextWith(exercise)
    submissionViews.setShown({
      id: 1,
      type: "ExerciseSubmission",
      exerciseId: exercise.id,
      backend: "mooc",
      exerciseName: "ex-1",
      courseTitle: "Course",
    })
    onTestFinished(() => submissionViews.setShown(undefined))
    const failures: ExerciseFailure[] = []
    const subscription = submissionViews.onDidFail((failed) => failures.push(failed))
    onTestFinished(() => subscription.dispose())

    await submitExercise(context, uri)

    expect(failures).toEqual([
      {
        exerciseId: exercise.id,
        headline: "Exercise submission failed.",
        error: refusal,
        tone: "warning",
      },
    ])
    expect(context.dialog.reportError).not.toHaveBeenCalled()
    expect(context.dialog.notification).not.toHaveBeenCalled()
  })

  test("in Restricted Mode submits nothing, and once trusted asks before submitting", async function () {
    const context = contextWith(exercise)
    const { trustGate, retries } = restrictedTrustGate()
    context.startup.trustGate = trustGate
    const executeCommand = vi.spyOn(vscode.commands, "executeCommand").mockResolvedValue(undefined)

    const result = await submitExercise(context, uri)

    expect(result.val).toBeInstanceOf(WorkspaceUntrustedError)
    expect(actions.submitExercise).not.toHaveBeenCalled()
    expect(vi.mocked(trustGate.refusal).mock.lastCall?.[1]).toEqual({
      message: "The course workspace is trusted now. Submit ex-1?",
      action: "Submit",
      expiredMessage:
        "That offer to submit ex-1 has expired, so nothing was sent. Submit it again to send your code as it is now.",
    })
    retries.at(-1)?.()
    expect(executeCommand).toHaveBeenCalledWith("tmc.submitExercise", uri)
  })

  test("asks before submitting without a file the exercise was given, and can reset instead", async function () {
    vi.mocked(actions.findMissingStudentFiles).mockResolvedValue(["src/arithfuncs.py"])
    const executeCommand = vi.spyOn(vscode.commands, "executeCommand").mockResolvedValue(undefined)
    for (const [answer, isSubmitted] of [
      [undefined, false],
      ["reset", false],
      ["submit", true],
    ] as const) {
      vi.mocked(actions.submitExercise).mockClear()
      const context = contextWith(exercise)
      vi.mocked(context.dialog.choose).mockResolvedValue(answer)

      await submitExercise(context, uri)

      expect(context.dialog.choose).toHaveBeenCalledWith(
        "src/arithfuncs.py is missing from ex-1. Submit anyway?",
        expect.anything(),
        ["Reset Exercise…", "reset"],
        ["Submit Anyway", "submit"],
      )
      expect(actions.submitExercise).toHaveBeenCalledTimes(isSubmitted ? 1 : 0)
    }
    expect(executeCommand).toHaveBeenCalledExactlyOnceWith("tmc.resetExercise", uri)
  })

  test("reports a failed submission under its own headline", async function () {
    const cause = new Error("langs exited with 1")
    vi.mocked(actions.submitExercise).mockResolvedValue(Err(cause))
    const context = contextWith(exercise)

    const result = await submitExercise(context, uri)

    expect(result.err).toBe(true)
    expect(context.dialog.reportError).toHaveBeenCalledExactlyOnceWith(
      "Exercise submission failed.",
      cause,
    )
  })

  test("submits nothing when the resource is not part of an exercise", async function () {
    const context = contextWith(undefined)

    const result = await submitExercise(context, uri)

    expect(actions.submitExercise).not.toHaveBeenCalled()
    expect(result.err).toBe(true)
    expect(context.dialog.errorNotification).toHaveBeenCalledOnce()
  })
})

// These run in the course workspace; opening it is `openWorkspace.test.ts`'s.
vi.mock("../../ui/courseWorkspace", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../ui/courseWorkspace")>()),
  isCourseWorkspaceOpen: () => true,
  openCourseWorkspaceForCommand: () => Promise.resolve(false),
  openExerciseInCourseWorkspace: () => Promise.resolve(false),
}))
