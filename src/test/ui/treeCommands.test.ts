import { Err, Ok } from "ts-results"
import { vi } from "vitest"
import * as vscode from "vscode"

import type { CourseIdentifier, ExerciseStatus as RowStatus } from "../../../shared/lib"
import { makeMoocKind, makeTmcKind } from "../../../shared/lib"
import { closeExercises as closeExercisesAction } from "../../actions/closeExercises"
import { downloadCourseExercises } from "../../actions/downloadCourseExercises"
import { downloadExerciseUpdates } from "../../actions/downloadExerciseUpdates"
import { downloadAndOpenExercises } from "../../actions/openExercises"
import type { ReadyActionContext } from "../../actions/types"
import type WorkspaceManager from "../../api/workspaceManager"
import { ExerciseStatus } from "../../api/workspaceManager"
import type { UserData } from "../../config/userdata"
import { BottleneckError } from "../../errors"
import { showExerciseSourceFile } from "../../ui/exerciseSourceFile"
import {
  closeCompletedExercises,
  closeExercises,
  dismissNewExercises,
  downloadExercises,
  openExerciseMaterial,
  openExercises,
  targetRows,
  updateCourseExercises,
} from "../../ui/treeview/treeCommands"
import {
  CourseTreeItem,
  ExerciseTreeItem,
  PartTreeItem,
  TrustCourseWorkspaceTreeItem,
} from "../../ui/treeview/treeview"
import { updateablesRegistry } from "../../ui/updateablesRegistry"
import { openWebLink } from "../../utilities/webLink"
import { moocCourseExercise } from "../fixtures/courses"
import { createMockActionContext } from "../mocks/actionContext"
import { createDialogMock } from "../mocks/dialog"

vi.mock("../../actions/downloadCourseExercises", () => ({
  downloadCourseExercises: vi.fn(async () => Ok.EMPTY),
}))
vi.mock("../../actions/downloadExerciseUpdates", () => ({
  downloadExerciseUpdates: vi.fn(async () => Ok({ updated: [], warnings: [] })),
}))
vi.mock("../../actions/openExercises", () => ({
  downloadAndOpenExercises: vi.fn(async () => Ok({ ids: [], exceededOpenLimit: undefined })),
  openExercises: vi.fn(),
}))
vi.mock("../../actions/closeExercises", () => ({
  closeExercises: vi.fn(async (_context: unknown, ids: unknown[]) => Ok(ids)),
}))
vi.mock("../../utilities/webLink", () => ({ openWebLink: vi.fn(async () => true) }))
vi.mock("../../ui/exerciseSourceFile", () => ({
  showExerciseSourceFile: vi.fn(async () => true),
}))

const BUSY = "Some of these exercises are already downloading."

const tmcCourse = makeTmcKind({ courseId: 1 })
const moocCourse = makeMoocKind({ moocCourseId: "course-uuid" })

function row(
  courseId: CourseIdentifier,
  id: number | string,
  status: RowStatus,
  fields: Partial<Pick<ExerciseTreeItem, "onDiskStatus" | "materialUrl">> = {},
): ExerciseTreeItem {
  return Object.assign(Object.create(ExerciseTreeItem.prototype) as ExerciseTreeItem, {
    id: `${courseId.kind}/${id}`,
    courseId,
    exerciseId:
      typeof id === "number"
        ? makeTmcKind({ tmcExerciseId: id })
        : makeMoocKind({ moocExerciseId: id }),
    status,
    ...fields,
  })
}

function courseRow(courseId: CourseIdentifier): CourseTreeItem {
  return Object.assign(Object.create(CourseTreeItem.prototype) as CourseTreeItem, { courseId })
}

function part(...children: ExerciseTreeItem[]): PartTreeItem {
  return Object.assign(Object.create(PartTreeItem.prototype) as PartTreeItem, { children })
}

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

function context(): ReadyActionContext {
  const [dialog] = createDialogMock()
  return { ...createMockActionContext(), dialog }
}

suite("Courses view commands", function () {
  beforeEach(function () {
    vi.clearAllMocks()
    updateablesRegistry.clear()
  })

  test("act on the selection when the clicked row is in it, else on that row alone", function () {
    const clicked = row(tmcCourse, 1, "missing")
    const other = row(tmcCourse, 2, "missing")

    expect(targetRows(clicked, [clicked, other])).toEqual([clicked, other])
    expect(targetRows(clicked, [other])).toEqual([clicked])
    expect(targetRows(clicked, undefined)).toEqual([clicked])
    expect(targetRows(undefined, [other])).toEqual([])
  })

  test("acts on no trust row selected along with exercises", function () {
    const clicked = row(tmcCourse, 1, "missing")

    expect(targetRows(clicked, [new TrustCourseWorkspaceTreeItem(), clicked])).toEqual([clicked])
  })

  test("download fetches only what is not on disk, one call per course", async function () {
    const actionContext = context()

    await downloadExercises(actionContext, [
      part(row(tmcCourse, 1, "missing"), row(tmcCourse, 2, "opened"), row(tmcCourse, 3, "new")),
      row(moocCourse, "m-1", "downloadFailed"),
      row(moocCourse, "m-2", "downloading"),
    ])

    expect(vi.mocked(downloadCourseExercises).mock.calls).toEqual([
      [
        actionContext,
        tmcCourse,
        [makeTmcKind({ tmcExerciseId: 1 }), makeTmcKind({ tmcExerciseId: 3 })],
      ],
      [actionContext, moocCourse, [makeMoocKind({ moocExerciseId: "m-1" })]],
    ])
  })

  test("download of an exercise that is also under a selected part fetches it once", async function () {
    const exercise = row(tmcCourse, 1, "missing")

    await downloadExercises(context(), [part(exercise), exercise])

    expect(vi.mocked(downloadCourseExercises).mock.calls[0]?.[2]).toEqual([
      makeTmcKind({ tmcExerciseId: 1 }),
    ])
  })

  test("a download refused as already running says so", async function () {
    vi.mocked(downloadCourseExercises).mockResolvedValueOnce(Err(new BottleneckError(BUSY)))
    const actionContext = context()

    await downloadExercises(actionContext, [row(tmcCourse, 2, "missing")])

    expect(actionContext.dialog.notification).toHaveBeenCalledWith(BUSY)
  })

  test("open skips what is already open or on its way", async function () {
    const actionContext = context()

    await openExercises(actionContext, [
      row(tmcCourse, 1, "closed"),
      row(tmcCourse, 2, "opened"),
      row(tmcCourse, 3, "missing"),
      row(tmcCourse, 4, "downloading"),
    ])

    expect(vi.mocked(downloadAndOpenExercises).mock.calls).toEqual([
      [
        actionContext,
        [makeTmcKind({ tmcExerciseId: 1 }), makeTmcKind({ tmcExerciseId: 3 })],
        tmcCourse,
        undefined,
        expect.any(Function),
      ],
    ])
  })

  test("open of one exercise row shows its main source file, even when it was open", async function () {
    const onDisk = { id: makeTmcKind({ tmcExerciseId: 2 }), exerciseSlug: "two" }
    const actionContext = {
      ...createMockActionContext({
        startup: {
          workspaceManager: { getExercise: () => onDisk } as unknown as WorkspaceManager,
        },
      }),
      dialog: createDialogMock()[0],
    }

    await openExercises(actionContext, [row(tmcCourse, 2, "opened")])

    expect(downloadAndOpenExercises).not.toHaveBeenCalled()
    const [shownIn, shown] = vi.mocked(showExerciseSourceFile).mock.calls[0] ?? []
    expect(shownIn).toBe(actionContext)
    expect(shown).toBe(onDisk)
  })

  test("open of one closed exercise row shows its file before its folder opens", async function () {
    const onDisk = { id: makeTmcKind({ tmcExerciseId: 1 }), exerciseSlug: "one" }
    const actionContext = {
      ...createMockActionContext({
        startup: {
          workspaceManager: { getExercise: () => onDisk } as unknown as WorkspaceManager,
        },
      }),
      dialog: createDialogMock()[0],
    }

    const opened = vi.fn()
    // As the action does: the exercise is on disk, and its folder joins the workspace after.
    vi.mocked(downloadAndOpenExercises).mockImplementationOnce(
      async (_context, _ids, _courseId, _place, onDownloaded) => {
        await onDownloaded?.()
        opened()
        return Ok({ ids: [], exceededOpenLimit: undefined, warnings: [] })
      },
    )

    await openExercises(actionContext, [row(tmcCourse, 1, "closed")])

    expect(showExerciseSourceFile).toHaveBeenCalledOnce()
    expect(vi.mocked(showExerciseSourceFile).mock.invocationCallOrder[0]).toBeLessThan(
      opened.mock.invocationCallOrder[0] ?? 0,
    )
  })

  test("download of one exercise row shows its main source file once it is on disk", async function () {
    const onDisk = { id: makeTmcKind({ tmcExerciseId: 2 }), exerciseSlug: "two" }
    const actionContext = {
      ...createMockActionContext({
        startup: {
          workspaceManager: { getExercise: () => onDisk } as unknown as WorkspaceManager,
        },
      }),
      dialog: createDialogMock()[0],
    }

    await downloadExercises(actionContext, [row(tmcCourse, 2, "missing")])

    expect(vi.mocked(showExerciseSourceFile).mock.calls[0]?.[1]).toBe(onDisk)
  })

  test("open of several rows, or of a part, shows no file", async function () {
    const actionContext = context()

    await openExercises(actionContext, [row(tmcCourse, 1, "closed"), row(tmcCourse, 3, "missing")])
    await openExercises(actionContext, [part(row(tmcCourse, 1, "closed"))])

    expect(showExerciseSourceFile).not.toHaveBeenCalled()
  })

  test("open warns past the open-exercise limit, offering to close the completed ones", async function () {
    vi.mocked(downloadAndOpenExercises).mockResolvedValueOnce(
      Ok({ ids: [], exceededOpenLimit: 50, warnings: [] }),
    )
    const actionContext = context()

    await openExercises(actionContext, [row(tmcCourse, 1, "closed")])

    expect(actionContext.dialog.warningNotification).toHaveBeenCalledWith(
      expect.stringMatching(/^You have over 50 exercises open/),
      ["Close Completed Exercises", expect.any(Function)],
    )
  })

  test("open opens a removed exercise only from disk, never downloading it", async function () {
    const actionContext = context()

    await openExercises(actionContext, [
      row(tmcCourse, 1, "removed", { onDiskStatus: ExerciseStatus.Closed }),
      row(tmcCourse, 2, "removed", { onDiskStatus: ExerciseStatus.Open }),
      row(tmcCourse, 3, "removed"),
    ])

    expect(vi.mocked(downloadAndOpenExercises).mock.calls).toEqual([
      [
        actionContext,
        [makeTmcKind({ tmcExerciseId: 1 })],
        tmcCourse,
        undefined,
        expect.any(Function),
      ],
    ])
  })

  test("close closes a removed exercise that is open", async function () {
    const actionContext = context()

    await closeExercises(actionContext, [
      row(tmcCourse, 1, "removed", { onDiskStatus: ExerciseStatus.Open }),
      row(tmcCourse, 2, "removed", { onDiskStatus: ExerciseStatus.Closed }),
    ])

    expect(vi.mocked(closeExercisesAction).mock.calls).toEqual([
      [actionContext, [makeTmcKind({ tmcExerciseId: 1 })], tmcCourse],
    ])
  })

  test("opens an exercise row's course material page", async function () {
    const url = "https://courses.example/org/o/courses/c/chapter-1/page"

    await openExerciseMaterial(context(), row(moocCourse, "ex", "missing", { materialUrl: url }))
    await openExerciseMaterial(context(), row(moocCourse, "other", "missing"))

    expect(vi.mocked(openWebLink).mock.calls).toEqual([[url]])
  })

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

  test("close closes only the open exercises", async function () {
    const actionContext = context()

    await closeExercises(actionContext, [row(tmcCourse, 1, "opened"), row(tmcCourse, 2, "closed")])

    expect(vi.mocked(closeExercisesAction).mock.calls).toEqual([
      [actionContext, [makeTmcKind({ tmcExerciseId: 1 })], tmcCourse],
    ])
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

  test("update downloads the updates the last check found for the course", async function () {
    const updates = [makeTmcKind({ tmcExerciseId: 5 })]
    updateablesRegistry.setMany([[tmcCourse, updates]])
    const actionContext = context()

    await updateCourseExercises(actionContext, courseRow(tmcCourse))

    expect(downloadExerciseUpdates).toHaveBeenCalledWith(
      actionContext,
      [{ courseId: tmcCourse, exerciseId: updates[0] }],
      false,
    )
  })

  test("update on an exercise row updates that exercise alone", async function () {
    updateablesRegistry.setMany([
      [tmcCourse, [makeTmcKind({ tmcExerciseId: 5 }), makeTmcKind({ tmcExerciseId: 6 })]],
    ])
    const actionContext = context()

    await updateCourseExercises(actionContext, row(tmcCourse, 6, "opened"))

    expect(downloadExerciseUpdates).toHaveBeenCalledWith(
      actionContext,
      [{ courseId: tmcCourse, exerciseId: makeTmcKind({ tmcExerciseId: 6 }) }],
      false,
    )
  })

  test("an update refused as already running says so", async function () {
    vi.mocked(downloadExerciseUpdates).mockResolvedValueOnce(Err(new BottleneckError(BUSY)))
    const actionContext = context()

    await updateCourseExercises(actionContext, courseRow(tmcCourse))

    expect(actionContext.dialog.notification).toHaveBeenCalledWith(BUSY)
  })

  test("dismissing the new exercises clears them from the stored course", async function () {
    const clearFromNewExercises = vi.fn().mockResolvedValue(Ok.EMPTY)
    const actionContext = {
      ...createMockActionContext({
        startup: { userData: { clearFromNewExercises } as unknown as UserData },
      }),
      dialog: createDialogMock()[0],
    }

    await dismissNewExercises(actionContext, tmcCourse)

    expect(clearFromNewExercises).toHaveBeenCalledExactlyOnceWith(tmcCourse)
  })
})

// These run in the course workspace; opening it is `openWorkspace.test.ts`'s.
vi.mock("../../ui/courseWorkspace", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../ui/courseWorkspace")>()),
  isCourseWorkspaceOpen: () => true,
  openCourseWorkspaceForCommand: () => Promise.resolve(false),
  openExerciseInCourseWorkspace: () => Promise.resolve(false),
}))
