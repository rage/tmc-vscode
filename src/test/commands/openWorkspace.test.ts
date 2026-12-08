import { Ok } from "ts-results"
import { vi } from "vitest"
import * as vscode from "vscode"

import { ActionKeys } from "../../../shared/lib"
import type { ReadyActionContext } from "../../actions/types"
import type { CourseWorkspaceSwitches } from "../../api/courseWorkspaceSwitches"
import type Dialog from "../../api/dialog"
import type WorkspaceManager from "../../api/workspaceManager"
import { ExerciseStatus } from "../../api/workspaceManager"
import { openExerciseOpenedBySwitch, openWorkspace } from "../../commands/openWorkspace"
import type Resources from "../../config/resources"
import type { UserData } from "../../config/userdata"
import { actionRegistry } from "../../ui/actionRegistry"
import {
  isCourseWorkspaceOpen,
  openCourseWorkspaceForCommand,
  openExerciseInCourseWorkspace,
} from "../../ui/courseWorkspace"
import { tmcLocalCourse } from "../fixtures/courses"
import { idOfTmcCourse, idOfTmcExercise } from "../fixtures/identifiers"
import { createMockActionContext } from "../mocks/actionContext"
import { createDialogMock } from "../mocks/dialog"
import type { HeldAction } from "../support/actions"
import { holdAction, runningLabels } from "../support/actions"

/** Keeps `count` downloads running until each is finished. */
function holdDownloads(count: number): HeldAction[] {
  return Array.from({ length: count }, (_, index) =>
    holdAction({
      key: `download/${index}`,
      label: `Downloading ${index}`,
      feedback: { kind: "statusBar" },
      whenRunning: "reject",
    }),
  )
}

/** Stubs one `vscode.workspace` member, which the mock exposes as a prototype getter. */
function stubWorkspace(key: "workspaceFile" | "workspaceFolders" | "name", value: unknown): void {
  Object.defineProperty(vscode.workspace, key, { value, configurable: true, writable: true })
}

const course = tmcLocalCourse({ name: "python-course", title: "Python Course" })

suite("openWorkspace command", function () {
  const courseWorkspaceFile = "/tmc/workspaces/python-course.code-workspace"

  let dialogMock: Dialog
  let prepareWorkspaceFileToOpen: ReturnType<typeof vi.fn>
  let recordSwitch: ReturnType<typeof vi.fn>
  let executeCommand: ReturnType<typeof vi.spyOn>
  let activeCourse: string | undefined

  function actionContext(): ReadyActionContext {
    return {
      ...createMockActionContext({
        startup: {
          courseWorkspaceSwitches: {
            record: recordSwitch,
          } as unknown as CourseWorkspaceSwitches,
          resources: {
            getWorkspaceFilePath: () => courseWorkspaceFile,
          } as unknown as Resources,
          workspaceManager: {
            prepareWorkspaceFileToOpen,
            activeCourse,
          } as unknown as WorkspaceManager,
        },
      }),
      dialog: dialogMock,
    }
  }

  function openedFolder(): unknown[] | undefined {
    return executeCommand.mock.calls.find((call: unknown[]) => call[0] === "vscode.openFolder")
  }

  beforeEach(function () {
    ;[dialogMock] = createDialogMock()
    prepareWorkspaceFileToOpen = vi.fn().mockResolvedValue(["chat.disableAIFeatures"])
    recordSwitch = vi.fn()
    activeCourse = undefined
    executeCommand = vi.spyOn(vscode.commands, "executeCommand").mockResolvedValue(undefined)
    stubWorkspace("workspaceFile", undefined)
    stubWorkspace("workspaceFolders", undefined)
    stubWorkspace("name", undefined)
  })

  afterEach(function () {
    vi.restoreAllMocks()
    stubWorkspace("workspaceFile", undefined)
    stubWorkspace("workspaceFolders", undefined)
    stubWorkspace("name", undefined)
  })

  test("focuses the explorer instead of reloading when the workspace is already open", async function () {
    stubWorkspace("workspaceFile", vscode.Uri.file(courseWorkspaceFile))

    await openWorkspace(actionContext(), course)

    expect(dialogMock.choose).not.toHaveBeenCalled()
    expect(openedFolder()).toBeUndefined()
    expect(executeCommand).toHaveBeenCalledWith("workbench.files.action.focusFilesExplorer")
  })

  test("opens the course workspace without asking in an empty window", async function () {
    await openWorkspace(actionContext(), course)

    expect(dialogMock.choose).not.toHaveBeenCalled()
    expect(openedFolder()).toEqual([
      "vscode.openFolder",
      expect.objectContaining({ fsPath: vscode.Uri.file(courseWorkspaceFile).fsPath }),
      { forceNewWindow: false },
    ])
  })

  test("waits for running downloads before writing the workspace file and opening it", async function () {
    const downloads = holdDownloads(2)

    const opening = openWorkspace(actionContext(), course)
    await vi.waitFor(() =>
      expect(runningLabels()).toContain(
        "Opening the Python Course course workspace once 2 downloads finish",
      ),
    )
    expect(prepareWorkspaceFileToOpen).not.toHaveBeenCalled()
    await downloads[0]?.finish()
    await vi.waitFor(() =>
      expect(runningLabels()).toContain(
        "Opening the Python Course course workspace once a download finishes",
      ),
    )
    await downloads[1]?.finish()
    await opening

    expect(openedFolder()).toBeDefined()
  })

  test("shows a cancellable action from the click", function () {
    const opening = openWorkspace(actionContext(), course)

    expect(actionRegistry.running).toMatchObject([
      {
        label: "Opening the Python Course course workspace",
        feedback: { kind: "notification" },
        isCancellable: true,
      },
    ])
    return opening
  })

  test("opens nothing once cancelled while downloads run", async function () {
    const downloads = holdDownloads(1)

    const opening = openWorkspace(actionContext(), course)
    await vi.waitFor(() => expect(runningLabels()).toHaveLength(2))
    actionRegistry.cancel(ActionKeys.global("openWorkspace"))
    await opening
    await downloads[0]?.finish()

    expect(prepareWorkspaceFileToOpen).not.toHaveBeenCalled()
    expect(openedFolder()).toBeUndefined()
  })

  test("a second request while one waits joins it instead of opening twice", async function () {
    const downloads = holdDownloads(1)

    const first = openWorkspace(actionContext(), course)
    const second = openWorkspace(actionContext(), course)
    await downloads[0]?.finish()
    await Promise.all([first, second])

    expect(
      executeCommand.mock.calls.filter((call: unknown[]) => call[0] === "vscode.openFolder"),
    ).toHaveLength(1)
  })

  // Course workspaces save on focus change, so leaving one loses nothing.
  test("switches from another course's workspace without asking", async function () {
    stubWorkspace("workspaceFile", vscode.Uri.file("/tmc/workspaces/other.code-workspace"))
    activeCourse = "other"

    await openWorkspace(actionContext(), course)

    expect(dialogMock.choose).not.toHaveBeenCalled()
    expect(openedFolder()).toBeDefined()
  })

  test("lists the course's open exercises in its workspace file before opening it", async function () {
    await openWorkspace(actionContext(), course)

    expect(prepareWorkspaceFileToOpen).toHaveBeenCalledWith("python-course", "tmc", true)
    expect(prepareWorkspaceFileToOpen.mock.invocationCallOrder[0]).toBeLessThan(
      executeCommand.mock.invocationCallOrder.at(-1) ?? 0,
    )
  })

  test("remembers the switch for the window it opens", async function () {
    await openWorkspace(actionContext(), course)

    expect(recordSwitch).toHaveBeenCalledWith(vscode.Uri.file(courseWorkspaceFile).fsPath, {
      isWalkthroughOpen: false,
      aiOffSettingsWritten: ["chat.disableAIFeatures"],
    })
  })

  test("remembers the walkthrough a switch in this window closes, not one a new window leaves", async function () {
    const initialTabGroups = vscode.window.tabGroups
    Object.defineProperty(vscode.window, "tabGroups", {
      value: { all: [{ tabs: [{ label: "Welcome", input: undefined }] }] },
      configurable: true,
    })
    try {
      await openWorkspace(actionContext(), course)
      stubWorkspace("workspaceFolders", [{ uri: vscode.Uri.file("/home/me/project"), index: 0 }])
      vi.mocked(dialogMock.choose).mockResolvedValue("newWindow")
      await openWorkspace(actionContext(), course)
    } finally {
      Object.defineProperty(vscode.window, "tabGroups", {
        value: initialTabGroups,
        configurable: true,
      })
    }

    expect(recordSwitch.mock.calls.map(([, state]) => state.isWalkthroughOpen)).toEqual([
      true,
      false,
    ])
  })

  test("asks, naming the course and the folder, before closing the student's own folder", async function () {
    stubWorkspace("workspaceFolders", [{ uri: vscode.Uri.file("/home/me/project"), index: 0 }])
    stubWorkspace("name", "project")
    vi.mocked(dialogMock.choose).mockResolvedValue("newWindow")

    await openWorkspace(actionContext(), course)

    expect(dialogMock.choose).toHaveBeenCalledWith(
      "Open the Python Course course workspace?",
      { detail: "project will close in this window." },
      ["Open Here", "here"],
      ["Open in New Window", "newWindow"],
    )
    expect(openedFolder()?.[2]).toEqual({ forceNewWindow: true })
  })

  test("opens nothing when the student declines", async function () {
    stubWorkspace("workspaceFile", vscode.Uri.file("/somewhere/else.code-workspace"))
    vi.mocked(dialogMock.choose).mockResolvedValue(undefined)

    await openWorkspace(actionContext(), course)

    expect(openedFolder()).toBeUndefined()
    // Declining is the answer; a toast offering the declined action again is not.
    expect(dialogMock.warningNotification).not.toHaveBeenCalled()
  })

  test("reports a workspace file it cannot write, once, and opens nothing", async function () {
    const error = new Error("disk full")
    prepareWorkspaceFileToOpen.mockRejectedValue(error)

    await openWorkspace(actionContext(), course)

    expect(dialogMock.reportError).toHaveBeenCalledExactlyOnceWith(
      "Could not open the course workspace.",
      error,
    )
    expect(openedFolder()).toBeUndefined()
  })
})

suite("opening an exercise in its course workspace", function () {
  const exercise = {
    id: idOfTmcExercise(1),
    courseId: idOfTmcCourse(42),
    backend: "tmc" as const,
    courseSlug: "python-course",
    exerciseSlug: "ex-1",
    status: ExerciseStatus.Open,
    uri: vscode.Uri.file("/exercises/ex-1"),
  }
  const storedCourse = tmcLocalCourse({ id: 42, name: "python-course", title: "Python Course" })
  let recordSwitch: ReturnType<typeof vi.fn>
  let executeCommand: ReturnType<typeof vi.spyOn>

  function contextIn(activeCourse: string | undefined, isOnDisk = true): ReadyActionContext {
    return createMockActionContext({
      startup: {
        courseWorkspaceSwitches: { record: recordSwitch } as unknown as CourseWorkspaceSwitches,
        resources: {
          getWorkspaceFilePath: () => "/tmc/workspaces/python-course.code-workspace",
        } as unknown as Resources,
        userData: {
          getCourse: () => Ok(storedCourse),
        } as unknown as UserData,
        workspaceManager: {
          activeCourse,
          activeCourseBackend: activeCourse === undefined ? undefined : "tmc",
          getExercise: () => (isOnDisk ? exercise : undefined),
          prepareWorkspaceFileToOpen: vi.fn().mockResolvedValue([]),
        } as unknown as WorkspaceManager,
      },
    })
  }

  beforeEach(function () {
    recordSwitch = vi.fn()
    executeCommand = vi.spyOn(vscode.commands, "executeCommand").mockResolvedValue(undefined)
    stubWorkspace("workspaceFile", undefined)
    stubWorkspace("workspaceFolders", undefined)
  })

  afterEach(function () {
    vi.restoreAllMocks()
  })

  test("opens the course workspace, leaving the exercise to open there", async function () {
    const handedOff = await openExerciseInCourseWorkspace(
      contextIn(undefined),
      exercise.courseId,
      exercise.id,
    )

    expect(handedOff).toBe(true)
    expect(recordSwitch).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({ exerciseToOpen: exercise.id }),
    )
    expect(executeCommand).toHaveBeenCalledWith("vscode.openFolder", expect.anything(), {
      forceNewWindow: false,
    })
  })

  test("does nothing in the course's own workspace, or for an exercise not on disk", async function () {
    expect(await isCourseWorkspaceOpen(contextIn("python-course"), exercise.courseId)).toBe(true)
    expect(
      await openExerciseInCourseWorkspace(
        contextIn(undefined, false),
        exercise.courseId,
        exercise.id,
      ),
    ).toBe(false)
    expect(executeCommand).not.toHaveBeenCalled()
  })

  test("a command that needs the course workspace opens it outside, and runs in it", async function () {
    expect(await openCourseWorkspaceForCommand(contextIn(undefined), exercise)).toBe(true)
    expect(await openCourseWorkspaceForCommand(contextIn("python-course"), exercise)).toBe(false)
  })

  test("the window it opens opens and shows the exercise", async function () {
    const openExercise = vi.fn().mockResolvedValue(Ok([exercise]))
    const context = createMockActionContext({
      startup: {
        userData: {
          getCourse: () => Ok(storedCourse),
        } as unknown as UserData,
        workspaceManager: {
          getExercise: () => exercise,
          openCourseExercises: openExercise,
          getExercisesByCourseSlug: () => [exercise],
        } as unknown as WorkspaceManager,
      },
    })

    await openExerciseOpenedBySwitch(context, exercise.id)

    expect(openExercise).toHaveBeenCalledWith("tmc", "python-course", [exercise.id])
  })
})
