import { Err, Ok } from "ts-results"
import * as vscode from "vscode"

import type { CourseHomeView, ExerciseIdentifier } from "../../../shared/lib"
import { LocalCourseData } from "../../../shared/lib"
import * as actions from "../../actions"
import type { ReadyActionContext } from "../../actions/types"
import type { FailureSink } from "../../api/withOperation"
import type WorkspaceManager from "../../api/workspaceManager"
import type { UserData } from "../../config/userdata"
import { runCourseAction, runExerciseAction } from "../../ui/courseActions"
import { buildCourseHomeView } from "../../ui/courseHome"
import { openCourseExercises } from "../../ui/exerciseFolders"
import { showExerciseSourceFile } from "../../ui/exerciseSourceFile"
import { recentPolicyChanges } from "../../ui/recentPolicyChanges"
import { recentUpdates } from "../../ui/recentUpdates"
import { moocLocalCourse, tmcCourseExercise, tmcLocalCourse } from "../fixtures/courses"
import { idOfTmcCourse, idOfTmcExercise } from "../fixtures/identifiers"
import { createMockActionContext } from "../mocks/actionContext"

vi.mock("../../actions", () => ({
  downloadCourseExercises: vi.fn(async () => Ok({ warnings: [] })),
  downloadExerciseUpdates: vi.fn(async () => Ok({ updated: [], warnings: [] })),
}))
vi.mock("../../ui/courseHome", () => ({ buildCourseHomeView: vi.fn() }))
vi.mock("../../ui/exerciseFolders", () => ({
  closeCompletedExercises: vi.fn(async () => {}),
  openCourseExercises: vi.fn(async () => {}),
}))
vi.mock("../../ui/exerciseSourceFile", () => ({ showExerciseSourceFile: vi.fn(async () => {}) }))

const COURSE = idOfTmcCourse(42)
const ON_DISK = { id: idOfTmcExercise(1), uri: vscode.Uri.file("/exercises/hello") }

function screen(): FailureSink {
  return { isVisible: () => true, show: vi.fn(), clear: vi.fn() }
}

/** Course 42 with exercise 1 on disk; exercise 9 belongs to course 43. */
function context(): ReadyActionContext {
  return createMockActionContext({
    startup: {
      userData: {
        getExercise: (id: ExerciseIdentifier) =>
          id.kind === "tmc" && id.data.tmcExerciseId === 9
            ? Ok({ course: tmcLocalCourse({ id: 43 }), exercise: tmcCourseExercise({ id: 9 }) })
            : Ok({ course: tmcLocalCourse({ id: 42 }), exercise: tmcCourseExercise({ id: 1 }) }),
        clearFromNewExercises: vi.fn(async () => Ok.EMPTY),
      } as unknown as UserData,
      workspaceManager: {
        getExercise: (id: ExerciseIdentifier) =>
          id.kind === "tmc" && id.data.tmcExerciseId === 1 ? ON_DISK : undefined,
      } as unknown as WorkspaceManager,
    },
  })
}

async function exerciseAction(
  actionContext: ReadyActionContext,
  exerciseId: ExerciseIdentifier,
  action: "open" | "download" | "reset" | "downloadOldSubmission",
): Promise<FailureSink> {
  const shownIn = screen()
  await runExerciseAction(actionContext, COURSE, exerciseId, action, shownIn)
  return shownIn
}

async function courseAction(
  actionContext: ReadyActionContext,
  action: Parameters<typeof runCourseAction>[2],
  courseId = COURSE,
): Promise<FailureSink> {
  const shownIn = screen()
  await runCourseAction(actionContext, courseId, action, shownIn)
  return shownIn
}

function viewWith(fields: Partial<CourseHomeView>): CourseHomeView {
  return { newExercises: [], updates: [], parts: [], ...fields } as CourseHomeView
}

suite("a screen's exercise actions", function () {
  beforeEach(function () {
    vi.clearAllMocks()
  })

  test("open downloads if needed and opens, with progress in the sidebar", async function () {
    const actionContext = context()

    await exerciseAction(actionContext, idOfTmcExercise(1), "open")

    expect(openCourseExercises).toHaveBeenCalledExactlyOnceWith(
      actionContext,
      COURSE,
      [idOfTmcExercise(1)],
      "coursesView",
      expect.objectContaining({ isVisible: expect.any(Function) }),
    )
  })

  test("open shows an exercise on disk before its folder opens", async function () {
    const actionContext = context()

    await exerciseAction(actionContext, idOfTmcExercise(1), "open")

    expect(showExerciseSourceFile).toHaveBeenCalledExactlyOnceWith(actionContext, ON_DISK)
    expect(vi.mocked(showExerciseSourceFile).mock.invocationCallOrder[0]).toBeLessThan(
      vi.mocked(openCourseExercises).mock.invocationCallOrder[0] ?? 0,
    )
  })

  test("download downloads the one exercise, with progress in the sidebar", async function () {
    const actionContext = context()

    await exerciseAction(actionContext, idOfTmcExercise(2), "download")

    expect(actions.downloadCourseExercises).toHaveBeenCalledExactlyOnceWith(
      actionContext,
      COURSE,
      [idOfTmcExercise(2)],
      "coursesView",
    )
  })

  test("reset and old submissions run their commands, which confirm first", async function () {
    const executeCommand = vi.spyOn(vscode.commands, "executeCommand").mockResolvedValue(undefined)
    const actionContext = context()

    await exerciseAction(actionContext, idOfTmcExercise(1), "reset")
    await exerciseAction(actionContext, idOfTmcExercise(1), "downloadOldSubmission")

    expect(executeCommand.mock.calls).toEqual([
      ["tmc.resetExercise", ON_DISK.uri],
      ["tmc.downloadOldSubmission", ON_DISK.uri],
    ])
  })

  test("says so in the screen when a reset targets an exercise no longer on disk", async function () {
    const actionContext = context()

    const shownIn = await exerciseAction(actionContext, idOfTmcExercise(2), "reset")

    expect(shownIn.show).toHaveBeenCalledExactlyOnceWith(
      "This exercise is not downloaded.",
      undefined,
      "error",
    )
    expect(actionContext.dialog.errorNotification).not.toHaveBeenCalled()
  })

  test("a download that fails says so in the screen, not in a notification", async function () {
    const actionContext = context()
    vi.mocked(actions.downloadCourseExercises).mockResolvedValueOnce(
      Err(new Error("the CLI exited with 1")),
    )

    const shownIn = await exerciseAction(actionContext, idOfTmcExercise(2), "download")

    expect(shownIn.show).toHaveBeenCalledExactlyOnceWith(
      "Could not download the exercise.",
      expect.objectContaining({ message: "the CLI exited with 1" }),
      "error",
    )
    expect(actionContext.dialog.reportError).not.toHaveBeenCalled()
  })
})

suite("a screen's course actions", function () {
  beforeEach(function () {
    vi.clearAllMocks()
  })

  test("download all downloads what can still be submitted, failed ones again, with progress in the sidebar", async function () {
    const actionContext = context()
    vi.mocked(buildCourseHomeView).mockReturnValue(
      Ok(
        viewWith({
          parts: [
            {
              key: "p",
              name: "Part 1",
              isDefaultOpen: true,
              exercises: [
                { id: idOfTmcExercise(1), status: "opened" },
                { id: idOfTmcExercise(2), status: "missing" },
                { id: idOfTmcExercise(3), status: "new" },
                { id: idOfTmcExercise(4), status: "expired" },
                { id: idOfTmcExercise(5), status: "downloadFailed" },
              ] as CourseHomeView["parts"][number]["exercises"],
            },
          ],
        }),
      ),
    )

    await courseAction(actionContext, "downloadAllExercises")

    expect(actions.downloadCourseExercises).toHaveBeenCalledExactlyOnceWith(
      actionContext,
      COURSE,
      [idOfTmcExercise(2), idOfTmcExercise(3), idOfTmcExercise(5)],
      "coursesView",
    )
  })

  test("downloads the new exercises the page lists, and dismisses them", async function () {
    const actionContext = context()
    vi.mocked(buildCourseHomeView).mockReturnValue(
      Ok(viewWith({ newExercises: [{ id: idOfTmcExercise(3), name: "lists" }] })),
    )

    await courseAction(actionContext, "downloadNewExercises")
    await courseAction(actionContext, "dismissNewExercises")

    expect(actions.downloadCourseExercises).toHaveBeenCalledExactlyOnceWith(
      actionContext,
      COURSE,
      [idOfTmcExercise(3)],
      "coursesView",
    )
    expect(actionContext.startup.userData.clearFromNewExercises).toHaveBeenCalledWith(COURSE)
  })

  test("updates the exercises the page lists as updateable", async function () {
    const actionContext = context()
    vi.mocked(buildCourseHomeView).mockReturnValue(
      Ok(viewWith({ updates: [{ id: idOfTmcExercise(1), name: "hello" }] })),
    )

    await courseAction(actionContext, "updateExercises")

    expect(actions.downloadExerciseUpdates).toHaveBeenCalledExactlyOnceWith(
      actionContext,
      [{ courseId: COURSE, exerciseId: idOfTmcExercise(1) }],
      false,
      "coursesView",
    )
  })

  test("leaves the updates that failed to the page's notice, showing any other warning", async function () {
    const actionContext = context()
    vi.mocked(buildCourseHomeView).mockReturnValue(
      Ok(viewWith({ updates: [{ id: idOfTmcExercise(1), name: "hello" }] })),
    )
    vi.mocked(actions.downloadExerciseUpdates).mockResolvedValueOnce(
      Ok({
        updated: [],
        warnings: [
          {
            headline: "Could not update hello.",
            error: new Error("not a package"),
            failedExercises: [idOfTmcExercise(1)],
          },
          { headline: "Could not refresh local exercises.", error: new Error("disk") },
        ],
      }),
    )
    const shownIn = await courseAction(actionContext, "updateExercises")

    expect(shownIn.clear).toHaveBeenCalledExactlyOnceWith("Could not update exercises.")
    expect(vi.mocked(shownIn.show).mock.calls.map(([headline]) => headline)).toEqual([
      "Could not refresh local exercises.",
    ])
  })

  test("updates nothing for a course that cannot be read", async function () {
    const actionContext = context()
    vi.mocked(buildCourseHomeView).mockReturnValue(Err(new Error("gone")))

    await courseAction(actionContext, "updateExercises")

    expect(actions.downloadExerciseUpdates).not.toHaveBeenCalled()
  })

  test("dismissing the AI policy notice forgets the change", async function () {
    const course = moocLocalCourse({ aiPolicy: "no_ai" })
    recentPolicyChanges.addChangeOf(course)

    await courseAction(context(), "dismissAiPolicyChange", LocalCourseData.getCourseId(course))

    expect(recentPolicyChanges.get(course)).toBeUndefined()
  })

  test("dismissing the update notice forgets what the automatic update replaced", async function () {
    recentUpdates.add(COURSE, ["hello"])

    await courseAction(context(), "dismissRecentUpdates")

    expect(recentUpdates.get(COURSE)).toEqual([])
  })

  test("Open Course Workspace opens the shown course's workspace", async function () {
    const executeCommand = vi.spyOn(vscode.commands, "executeCommand").mockResolvedValue(undefined)
    onTestFinished(() => executeCommand.mockRestore())

    await courseAction(context(), "openCourseWorkspace")

    expect(executeCommand).toHaveBeenCalledExactlyOnceWith("tmc.openCourseWorkspace", COURSE)
  })
})

// These run in the course workspace; opening it is `openWorkspace.test.ts`'s.
vi.mock("../../ui/courseWorkspace", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../ui/courseWorkspace")>()),
  isCourseWorkspaceOpen: () => true,
  openCourseWorkspaceForCommand: () => Promise.resolve(false),
  openExerciseInCourseWorkspace: () => Promise.resolve(false),
}))
