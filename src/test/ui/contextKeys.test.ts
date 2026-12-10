import { Err, Ok } from "ts-results"
import { vi } from "vitest"
import * as vscode from "vscode"

import type { ExerciseIdentifier, LocalCourseData } from "../../../shared/lib"
import { makeMoocKind } from "../../../shared/lib"
import type WorkspaceManager from "../../api/workspaceManager"
import type { WorkspaceExercise } from "../../api/workspaceManager"
import {
  trackActiveEditorExercise,
  trackActiveExerciseIsPython,
  trackActiveExerciseRemoved,
  trackActiveExerciseSubmitRefused,
  exerciseFolderLists,
  trackExerciseFolders,
  trackHasCourses,
  trackHasDownloadedExercises,
} from "../../ui/contextKeys"
import { moocCourseExercise, moocLocalCourse } from "../fixtures/courses"
import { idOfMoocCourse, idOfMoocExercise } from "../fixtures/identifiers"
import type { WorkspaceManagerMockValues } from "../mocks/workspaceManager"
import { createWorkspaceMangerMock } from "../mocks/workspaceManager"
import { makeTmpDirs } from "../utils"

suite("trackActiveEditorExercise", function () {
  let executeCommand: ReturnType<typeof vi.fn<(...args: unknown[]) => Promise<unknown>>>
  let editorChanged: () => void
  let workspaceManager: WorkspaceManager
  let workspace: WorkspaceManagerMockValues
  const exercisesChanged = (): void => workspace.exercisesChanged.fire()

  function track(): vscode.Disposable {
    vi.spyOn(vscode.window, "onDidChangeActiveTextEditor").mockImplementation(((
      listener: () => void,
    ) => {
      editorChanged = listener
      return new vscode.Disposable(() => {})
    }) as never)
    return trackActiveEditorExercise(workspaceManager)
  }

  function keyUpdates(): unknown[] {
    return executeCommand.mock.calls
      .filter(
        ([command, key]) =>
          command === "setContext" && key === "test-my-code:ActiveEditorIsExercise",
      )
      .map(([, , value]) => value)
  }

  beforeEach(function () {
    executeCommand = vi.fn(async () => undefined)
    vi.spyOn(vscode.commands, "executeCommand").mockImplementation(executeCommand)
    ;[workspaceManager, workspace] = createWorkspaceMangerMock()
  })

  afterEach(function () {
    vi.restoreAllMocks()
  })

  test("sets the key from the editor open at start", function () {
    workspace.activeExercise = { exerciseSlug: "part01-01" } as WorkspaceExercise
    track()

    expect(keyUpdates()).toEqual([true])
  })

  test("follows the active editor, and exercises appearing under it", function () {
    track()
    workspace.activeExercise = { exerciseSlug: "part01-01" } as WorkspaceExercise
    editorChanged()
    workspace.activeExercise = undefined
    editorChanged()
    workspace.activeExercise = { exerciseSlug: "part01-02" } as WorkspaceExercise
    exercisesChanged()

    expect(keyUpdates()).toEqual([false, true, false, true])
  })

  test("writes the key only when it changes", function () {
    track()
    editorChanged()
    exercisesChanged()

    expect(keyUpdates()).toEqual([false])
  })
})

function exerciseIn(files: Record<string, string>): WorkspaceExercise {
  return { uri: vscode.Uri.file(makeTmpDirs(files)) } as WorkspaceExercise
}

suite("trackActiveExerciseIsPython", function () {
  afterEach(function () {
    vi.restoreAllMocks()
  })

  test("is set while the active editor's exercise is in Python", function () {
    const executeCommand = vi.spyOn(vscode.commands, "executeCommand").mockResolvedValue(undefined)
    vi.spyOn(vscode.window, "onDidChangeActiveTextEditor").mockImplementation(
      (() => new vscode.Disposable(() => {})) as never,
    )
    const [workspaceManager, workspace] = createWorkspaceMangerMock()

    trackActiveExerciseIsPython(workspaceManager)
    workspace.activeExercise = exerciseIn({ "src/main.py": "" })
    workspace.exercisesChanged.fire()
    workspace.activeExercise = exerciseIn({ "pom.xml": "", "src/Main.java": "" })
    workspace.exercisesChanged.fire()

    const updates = executeCommand.mock.calls
      .filter(
        ([command, key]) =>
          command === "setContext" && key === "test-my-code:ActiveExerciseIsPython",
      )
      .map(([, , value]) => value)
    expect(updates).toEqual([false, true, false])
  })
})

suite("trackHasCourses", function () {
  afterEach(function () {
    vi.restoreAllMocks()
  })

  test("sets the key from the stored courses, and on each change it makes", function () {
    const executeCommand = vi.spyOn(vscode.commands, "executeCommand").mockResolvedValue(undefined)
    let courses: LocalCourseData[] = []
    const changed = new vscode.EventEmitter<undefined>()

    trackHasCourses({ getCourses: () => courses, onDidChangeCourses: changed.event })
    changed.fire(undefined)
    courses = [{} as LocalCourseData]
    changed.fire(undefined)
    changed.fire(undefined)
    courses = []
    changed.fire(undefined)

    const updates = executeCommand.mock.calls
      .filter(([command, key]) => command === "setContext" && key === "test-my-code:HasCourses")
      .map(([, , value]) => value)
    expect(updates).toEqual([false, true, false])
  })
})

suite("trackHasDownloadedExercises", function () {
  afterEach(function () {
    vi.restoreAllMocks()
  })

  test("sets the key from the exercises on disk, and on each change of them", function () {
    const executeCommand = vi.spyOn(vscode.commands, "executeCommand").mockResolvedValue(undefined)
    const [workspaceManager, workspace] = createWorkspaceMangerMock()
    workspace.getExercises = []

    trackHasDownloadedExercises(workspaceManager)
    workspace.getExercises = [workspace.getExercisesByCoursePythonCourse[0]!]
    workspace.exercisesChanged.fire()

    const updates = executeCommand.mock.calls
      .filter(
        ([command, key]) =>
          command === "setContext" && key === "test-my-code:HasDownloadedExercises",
      )
      .map(([, , value]) => value)
    expect(updates).toEqual([false, true])
  })
})

suite("trackActiveExerciseRemoved", function () {
  afterEach(function () {
    vi.restoreAllMocks()
  })

  test("is set while the active exercise's course is stored but no longer lists it", function () {
    const executeCommand = vi.spyOn(vscode.commands, "executeCommand").mockResolvedValue(undefined)
    vi.spyOn(vscode.window, "onDidChangeActiveTextEditor").mockImplementation(
      (() => new vscode.Disposable(() => {})) as never,
    )
    const [workspaceManager, workspace] = createWorkspaceMangerMock()
    workspace.activeExercise = { id: idOfMoocExercise("e1") } as WorkspaceExercise
    let isListed = true
    const changed = new vscode.EventEmitter<undefined>()

    trackActiveExerciseRemoved(workspaceManager, {
      getExercise: () => (isListed ? Ok({} as never) : Err(new Error("No stored exercise"))),
      getCourse: () => Ok({} as never),
      onDidChangeCourses: changed.event,
    })
    isListed = false
    changed.fire(undefined)

    const updates = executeCommand.mock.calls
      .filter(
        ([command, key]) =>
          command === "setContext" && key === "test-my-code:ActiveExerciseRemoved",
      )
      .map(([, , value]) => value)
    expect(updates).toEqual([false, true])
  })
})

suite("trackActiveExerciseSubmitRefused", function () {
  afterEach(function () {
    vi.restoreAllMocks()
  })

  test("is set while the backend would refuse a submission of the active exercise", function () {
    const executeCommand = vi.spyOn(vscode.commands, "executeCommand").mockResolvedValue(undefined)
    vi.spyOn(vscode.window, "onDidChangeActiveTextEditor").mockImplementation(
      (() => new vscode.Disposable(() => {})) as never,
    )
    const [workspaceManager, workspace] = createWorkspaceMangerMock()
    workspace.activeExercise = { id: idOfMoocExercise("e1") } as WorkspaceExercise
    let triesLeft = 1
    const changed = new vscode.EventEmitter<undefined>()

    trackActiveExerciseSubmitRefused(workspaceManager, {
      getExercise: () =>
        Ok({
          course: moocLocalCourse(),
          exercise: makeMoocKind(moocCourseExercise({ id: "e1", triesLeft, maxTries: 2 })),
        }),
      onDidChangeCourses: changed.event,
    })
    triesLeft = 0
    changed.fire(undefined)

    const updates = executeCommand.mock.calls
      .filter(
        ([command, key]) =>
          command === "setContext" && key === "test-my-code:ActiveExerciseSubmitRefused",
      )
      .map(([, , value]) => value)
    expect(updates).toEqual([false, true])
  })
})

const folder = (slug: string): WorkspaceExercise =>
  ({
    id: idOfMoocExercise(slug),
    courseId: idOfMoocCourse("course-1"),
    uri: vscode.Uri.file(`/tmc/${slug}`),
  }) as WorkspaceExercise

suite("exerciseFolderLists", function () {
  const course = moocLocalCourse()
  afterEach(function () {
    vi.useRealTimers()
    vi.restoreAllMocks()
  })
  function storedOf(exercises: Record<string, Parameters<typeof moocCourseExercise>[0]>) {
    return {
      getCourse: () => Ok(course),
      getExercise: (id: ExerciseIdentifier) => {
        const slug = id.kind === "mooc" ? id.data.moocExerciseId : ""
        const found = exercises[slug]
        return found
          ? Ok({ course, exercise: makeMoocKind(moocCourseExercise({ id: slug, ...found })) })
          : Err(new Error("No stored exercise"))
      },
    }
  }

  test("sorts folders by what the Explorer menu must hide", function () {
    const lists = exerciseFolderLists(
      [folder("open"), folder("refused"), folder("gone")],
      storedOf({
        open: { pageUrl: "https://courses.mooc.fi/p", hasModelSolution: true },
        refused: { outOfTries: true, triesLeft: 0, maxTries: 1 },
      }),
      new Date("2026-06-01T12:00:00Z"),
    )

    expect(lists).toEqual({
      "test-my-code:ExerciseFolders": ["/tmc/open", "/tmc/refused", "/tmc/gone"].map(
        (path) => vscode.Uri.file(path).fsPath,
      ),
      "test-my-code:PythonExerciseFolders": [],
      "test-my-code:RemovedExerciseFolders": [vscode.Uri.file("/tmc/gone").fsPath],
      "test-my-code:SubmitRefusedExerciseFolders": [vscode.Uri.file("/tmc/refused").fsPath],
      "test-my-code:NoModelSolutionExerciseFolders": [vscode.Uri.file("/tmc/refused").fsPath],
      "test-my-code:NoExercisePageExerciseFolders": [vscode.Uri.file("/tmc/refused").fsPath],
    })
  })

  test("spells a folder as its workspace folder does, which the Explorer compares exactly", function () {
    const root = vscode.Uri.file("/TMC/open")
    vi.spyOn(vscode.workspace, "getWorkspaceFolder").mockReturnValue({
      index: 0,
      name: "open",
      uri: root,
    })

    const lists = exerciseFolderLists([folder("open")], storedOf({}), new Date())

    expect(lists["test-my-code:ExerciseFolders"]).toEqual([root.fsPath])
  })

  test("lists the folders of Python exercises", function () {
    const python = exerciseIn({ "src/main.py": "" })
    const java = exerciseIn({ "pom.xml": "", "src/Main.java": "" })

    const lists = exerciseFolderLists(
      [python, java].map((exercise, index) => ({ ...folder(`ex${index}`), uri: exercise.uri })),
      storedOf({}),
      new Date(),
    )

    expect(lists["test-my-code:PythonExerciseFolders"]).toEqual([python.uri.fsPath])
  })

  test("trackExerciseFolders sets every list, and again only when one changes", function () {
    vi.useFakeTimers()
    const executeCommand = vi.spyOn(vscode.commands, "executeCommand").mockResolvedValue(undefined)
    const [workspaceManager, workspace] = createWorkspaceMangerMock()
    workspace.getExercises = [folder("a")]
    const changed = new vscode.EventEmitter<undefined>()

    trackExerciseFolders(workspaceManager, {
      ...storedOf({ a: {} }),
      onDidChangeCourses: changed.event,
    })
    const setsAfterStart = executeCommand.mock.calls.length
    changed.fire(undefined)
    vi.runAllTimers()

    expect(setsAfterStart).toBe(6)
    expect(executeCommand).toHaveBeenCalledWith("setContext", "test-my-code:ExerciseFolders", [
      vscode.Uri.file("/tmc/a").fsPath,
    ])
    expect(executeCommand.mock.calls).toHaveLength(setsAfterStart)

    workspace.getExercises = [folder("a"), folder("b")]
    changed.fire(undefined)
    changed.fire(undefined)
    vi.runAllTimers()

    expect(executeCommand.mock.calls).toHaveLength(setsAfterStart * 2)
  })
})
