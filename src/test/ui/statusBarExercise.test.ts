import { Err, Ok } from "ts-results"
import { vi } from "vitest"
import * as vscode from "vscode"

import type { LocalCourseExercise } from "../../../shared/lib"
import { makeMoocKind } from "../../../shared/lib"
import type { WorkspaceExercise } from "../../api/workspaceManager"
import type { ExerciseStatusSources } from "../../ui/statusBarExercise"
import { ExerciseStatusBarItem } from "../../ui/statusBarExercise"
import { moocCourseExercise, moocLocalCourse } from "../fixtures/courses"
import { idOfMoocExercise } from "../fixtures/identifiers"
import { exerciseHelloWorld } from "../fixtures/workspaceManager"
import type { FakeStatusBarItem } from "../mocks/statusBar"
import { fakeStatusBarItems, tooltipText } from "../mocks/statusBar"
import type { WorkspaceManagerMockValues } from "../mocks/workspaceManager"
import { createWorkspaceMangerMock } from "../mocks/workspaceManager"

function storedExercise(awardedPoints: number, availablePoints: number): LocalCourseExercise {
  return makeMoocKind(
    moocCourseExercise({
      id: "exercise-uuid",
      name: exerciseHelloWorld.exerciseSlug,
      awardedPoints,
      availablePoints,
      passed: awardedPoints === availablePoints,
    }),
  )
}

const STORED_ID = idOfMoocExercise("exercise-uuid")
const onDiskExercise: WorkspaceExercise = { ...exerciseHelloWorld, id: STORED_ID, backend: "mooc" }

const course = moocLocalCourse({ id: "course-uuid" })

interface Harness {
  sources: ExerciseStatusSources
  workspace: WorkspaceManagerMockValues
  stored: { exercise: LocalCourseExercise | undefined }
  editorChanged: vscode.EventEmitter<void>
  coursesChanged: vscode.EventEmitter<undefined>
}

function harness(): Harness {
  const [workspaceManager, workspace] = createWorkspaceMangerMock()
  workspace.activeExercise = onDiskExercise
  workspace.getExerciseByPath = onDiskExercise
  const stored = { exercise: storedExercise(1, 2) as LocalCourseExercise | undefined }
  const editorChanged = new vscode.EventEmitter<void>()
  const coursesChanged = new vscode.EventEmitter<undefined>()
  vi.spyOn(vscode.window, "onDidChangeActiveTextEditor").mockImplementation(
    editorChanged.event as never,
  )
  const sources: ExerciseStatusSources = {
    workspaceManager,
    userData: {
      getExercise: () =>
        stored.exercise
          ? Ok({ course, exercise: stored.exercise })
          : Err(new Error("no such exercise")),
      getCourse: () => Ok(course),
      getExerciseInClosedChapter(id) {
        const shown = this.getCourse(onDiskExercise.courseId)
        const closed =
          shown.ok && shown.val.kind === "mooc"
            ? (shown.val.data.closedChapters ?? [])
                .flatMap((chapter) => chapter.exercises)
                .find((x) => id.kind === "mooc" && x.id === id.data.moocExerciseId)
            : undefined
        return closed && shown.ok
          ? Ok({ course: shown.val, exercise: makeMoocKind(closed) })
          : Err(new Error("no such exercise"))
      },
      onDidChangeCourses: coursesChanged.event,
    },
  }
  return { sources, workspace, stored, editorChanged, coursesChanged }
}

suite("ExerciseStatusBarItem", function () {
  let items: FakeStatusBarItem[]
  let created: ExerciseStatusBarItem[]

  function track(exerciseItem: ExerciseStatusBarItem): void {
    created.push(exerciseItem)
  }

  beforeEach(function () {
    items = fakeStatusBarItems()
    created = []
  })

  afterEach(function () {
    for (const exerciseItem of created) {
      exerciseItem.dispose()
    }
    vi.restoreAllMocks()
  })

  function itemOf(): FakeStatusBarItem {
    const [item] = items
    if (!item) {
      throw new Error("no status bar item was created")
    }
    return item
  }

  test("names the active exercise and its points, on the right", function () {
    const { sources } = harness()
    track(new ExerciseStatusBarItem(sources))
    const item = itemOf()

    expect(item.id).toBe("tmc.activeExercise")
    expect(item.alignment).toBe(vscode.StatusBarAlignment.Right)
    expect(item.name).toBe("TestMyCode Exercise")
    expect(item.command).toMatchObject({
      command: "tmc.revealExerciseInSidebar",
      arguments: [onDiskExercise.uri],
    })
    expect(item.isShown).toBe(true)
    expect(item.text).toBe(`$(beaker) ${exerciseHelloWorld.exerciseSlug}, 1/2`)
    expect(item.accessibilityInformation?.label).toContain("1 of 2 points")
    expect(tooltipText(item)).toContain("1/2 points")
  })

  test("shows a course name in the tooltip as text, never as markdown", function () {
    const h = harness()
    const courseSlug = "[x](command:tmc.wipe)"
    h.workspace.activeExercise = { ...onDiskExercise, courseSlug }
    const appendText = vi.spyOn(vscode.MarkdownString.prototype, "appendText")
    const appendMarkdown = vi.spyOn(vscode.MarkdownString.prototype, "appendMarkdown")
    track(new ExerciseStatusBarItem(h.sources))

    expect(appendText).toHaveBeenCalledWith(courseSlug)
    expect(appendMarkdown.mock.calls.flat().join("")).not.toContain(courseSlug)
  })

  test("leaves the points out when the exercise has none", function () {
    const h = harness()
    h.stored.exercise = storedExercise(0, 0)
    track(new ExerciseStatusBarItem(h.sources))

    expect(itemOf().text).toBe(`$(beaker) ${exerciseHelloWorld.exerciseSlug}`)
  })

  test("hides on a file outside every exercise, and comes back", function () {
    const h = harness()
    track(new ExerciseStatusBarItem(h.sources))

    h.workspace.activeExercise = undefined
    h.editorChanged.fire()
    expect(itemOf().isShown).toBe(false)

    h.workspace.activeExercise = onDiskExercise
    h.editorChanged.fire()
    expect(itemOf().isShown).toBe(true)
  })

  test("stays while a panel beside the exercise's editor has the focus", function () {
    const h = harness()
    track(new ExerciseStatusBarItem(h.sources))
    const visible = vi.spyOn(vscode.window, "visibleTextEditors", "get")

    h.workspace.activeExercise = undefined
    visible.mockReturnValue([{ document: { uri: onDiskExercise.uri } } as vscode.TextEditor])
    h.editorChanged.fire()
    expect(itemOf().isShown).toBe(true)

    visible.mockReturnValue([])
    h.editorChanged.fire()
    expect(itemOf().isShown).toBe(false)
  })

  test("picks up new points when the courses change", function () {
    const h = harness()
    track(new ExerciseStatusBarItem(h.sources))

    h.stored.exercise = storedExercise(2, 2)
    h.coursesChanged.fire(undefined)

    expect(itemOf().text).toContain("2/2")
    expect(tooltipText(itemOf())).toContain("passed")
  })

  test("says the points wait for the chapter's lock instead of showing them", function () {
    const h = harness()
    h.stored.exercise = makeMoocKind(
      moocCourseExercise({
        id: "exercise-uuid",
        name: exerciseHelloWorld.exerciseSlug,
        availablePoints: 2,
        pendingReview: "awaits_chapter_lock",
      }),
    )
    track(new ExerciseStatusBarItem(h.sources))

    expect(itemOf().text).toContain("$(milestone) waiting for the chapter to be locked")
    expect(itemOf().text).not.toContain("0/2")
  })

  test("shows points already given while a review is pending", function () {
    const h = harness()
    h.stored.exercise = makeMoocKind(
      moocCourseExercise({
        id: "exercise-uuid",
        name: exerciseHelloWorld.exerciseSlug,
        awardedPoints: 1,
        availablePoints: 2,
        pendingReview: "awaits_teacher",
      }),
    )
    track(new ExerciseStatusBarItem(h.sources))

    expect(itemOf().text).toContain("1/2")
    expect(itemOf().text).toContain("waiting for teacher review")
  })

  test("says when the backend reports no tries left", function () {
    const h = harness()
    h.stored.exercise = makeMoocKind(
      moocCourseExercise({
        id: "exercise-uuid",
        name: exerciseHelloWorld.exerciseSlug,
        awardedPoints: 1,
        availablePoints: 2,
        outOfTries: true,
      }),
    )
    track(new ExerciseStatusBarItem(h.sources))

    expect(tooltipText(itemOf())).toContain("1/2 points, no tries left")
  })

  test.each([
    [{ maxTries: 3, triesLeft: 1 }, "1 try left", "1 try left"],
    [{ deadline: "2000-01-01T00:00:00Z" }, "$(watch) deadline passed", "deadline passed"],
    [{ outOfTries: true }, "$(circle-slash) no tries left", "no tries left"],
    [{ exerciseLocked: true }, "$(lock) locked by the teacher", "locked by the teacher"],
    [
      { pendingReview: "awaits_teacher" },
      "$(eye) waiting for teacher review",
      "waiting for teacher review",
    ],
  ] as const)("shows where the exercise stands in its text: %o", function (data, shown, standing) {
    const h = harness()
    h.stored.exercise = makeMoocKind(
      moocCourseExercise({
        id: "exercise-uuid",
        name: exerciseHelloWorld.exerciseSlug,
        awardedPoints: 1,
        availablePoints: 2,
        ...data,
      }),
    )
    track(new ExerciseStatusBarItem(h.sources))

    expect(itemOf().text).toBe(`$(beaker) ${exerciseHelloWorld.exerciseSlug}, 1/2, ${shown}`)
    expect(itemOf().accessibilityInformation?.label).toContain(standing)
    expect(itemOf().accessibilityInformation?.label).not.toContain("$(")
  })

  test("stops listening when disposed", function () {
    const h = harness()
    const exerciseItem = new ExerciseStatusBarItem(h.sources)

    exerciseItem.dispose()
    h.stored.exercise = storedExercise(2, 2)
    h.coursesChanged.fire(undefined)

    expect(itemOf().isDisposed).toBe(true)
    expect(itemOf().text).toContain("1/2")
  })
})
