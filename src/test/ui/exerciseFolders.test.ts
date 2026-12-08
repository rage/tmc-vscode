import { Ok } from "ts-results"
import { vi } from "vitest"
import * as vscode from "vscode"

import { makeMoocKind, makeTmcKind } from "../../../shared/lib"
import { closeExercises as closeExercisesAction } from "../../actions/closeExercises"
import { downloadAndOpenExercises } from "../../actions/openExercises"
import type { ReadyActionContext } from "../../actions/types"
import type WorkspaceManager from "../../api/workspaceManager"
import { ExerciseStatus } from "../../api/workspaceManager"
import { openExerciseMaterial } from "../../commands/openExerciseMaterial"
import type { UserData } from "../../config/userdata"
import { closeCompletedExercises, openCourseExercises } from "../../ui/exerciseFolders"
import { openWebLink } from "../../utilities/webLink"
import { moocCourseExercise } from "../fixtures/courses"
import { createMockActionContext } from "../mocks/actionContext"
import { createDialogMock } from "../mocks/dialog"

vi.mock("../../actions/openExercises", () => ({
  downloadAndOpenExercises: vi.fn(async () => Ok({ ids: [], exceededOpenLimit: undefined })),
  openExercises: vi.fn(),
}))
vi.mock("../../actions/closeExercises", () => ({
  closeExercises: vi.fn(async (_context: unknown, ids: unknown[]) => Ok(ids)),
}))
vi.mock("../../utilities/webLink", () => ({ openWebLink: vi.fn(async () => true) }))

const tmcCourse = makeTmcKind({ courseId: 1 })

function courseContext(): ReadyActionContext {
  const course = makeTmcKind({
    id: 1,
    name: "python-course",
    exercises: [
      { id: 1, name: "part01-01_done", passed: true },
      { id: 2, name: "part01-02_todo", passed: false },
      { id: 3, name: "part01-03_closed", passed: true },
    ],
  })
  const workspaceExercises = [
    { id: makeTmcKind({ tmcExerciseId: 1 }), status: ExerciseStatus.Open },
    { id: makeTmcKind({ tmcExerciseId: 2 }), status: ExerciseStatus.Open },
    { id: makeTmcKind({ tmcExerciseId: 3 }), status: ExerciseStatus.Closed },
  ]
  const [dialog] = createDialogMock()
  return {
    ...createMockActionContext({
      startup: {
        userData: { getCourse: () => Ok(course) } as unknown as UserData,
        workspaceManager: {
          getExercisesByCourseSlug: () => workspaceExercises,
        } as unknown as WorkspaceManager,
      },
    }),
    dialog,
  }
}

suite("exercise folders", function () {
  beforeEach(function () {
    vi.clearAllMocks()
  })

  test("opening warns past the open-exercise limit, offering to close the completed ones", async function () {
    vi.mocked(downloadAndOpenExercises).mockResolvedValueOnce(
      Ok({ ids: [], exceededOpenLimit: 50, warnings: [] }),
    )
    const [dialog] = createDialogMock()
    const actionContext = { ...createMockActionContext(), dialog }

    await openCourseExercises(actionContext, tmcCourse, [makeTmcKind({ tmcExerciseId: 1 })])

    expect(actionContext.dialog.warningNotification).toHaveBeenCalledWith(
      expect.stringMatching(/^You have over 50 exercises open/),
      ["Close Completed Exercises", expect.any(Function)],
    )
  })

  suite("closing the completed exercises", function () {
    test("closes the passed exercises still open, and says how many", async function () {
      const actionContext = courseContext()

      await closeCompletedExercises(actionContext, tmcCourse)

      expect(vi.mocked(closeExercisesAction).mock.calls).toEqual([
        [actionContext, [makeTmcKind({ tmcExerciseId: 1 })], tmcCourse],
      ])
      expect(actionContext.dialog.statusMessage).toHaveBeenCalledWith(
        "Closed 1 completed exercise.",
      )
    })

    test("says so when there is nothing to close", async function () {
      vi.mocked(closeExercisesAction).mockClear()
      const actionContext = courseContext()
      const workspaceManager = actionContext.startup.workspaceManager as unknown as {
        getExercisesByCourseSlug: () => unknown[]
      }
      workspaceManager.getExercisesByCourseSlug = () => []

      await closeCompletedExercises(actionContext, tmcCourse)

      expect(closeExercisesAction).not.toHaveBeenCalled()
      expect(actionContext.dialog.notification).toHaveBeenCalledWith(
        "No completed exercises are open.",
      )
    })
  })
})

suite("the exercise material command", function () {
  test("opens the course material page of the exercise a file belongs to", async function () {
    const url = "https://courses.example/org/o/courses/c/chapter-1/page"
    const file = vscode.Uri.file("/exercises/c/hello/src/main.py")
    const actionContext = createMockActionContext({
      startup: {
        workspaceManager: {
          getExerciseContaining: (uri: vscode.Uri) =>
            uri === file ? { id: makeMoocKind({ moocExerciseId: "ex" }) } : undefined,
        } as unknown as WorkspaceManager,
        userData: {
          getExercise: () =>
            Ok({ exercise: makeMoocKind(moocCourseExercise({ id: "ex", pageUrl: url })) }),
        } as unknown as UserData,
      },
    })

    await openExerciseMaterial(actionContext, file)
    await openExerciseMaterial(actionContext, vscode.Uri.file("/elsewhere.py"))

    expect(vi.mocked(openWebLink).mock.calls).toEqual([[`${url}#ex`]])
  })
})
