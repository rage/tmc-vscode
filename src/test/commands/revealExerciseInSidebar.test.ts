import { Ok } from "ts-results"
import { vi } from "vitest"
import * as vscode from "vscode"

import type WorkspaceManager from "../../api/workspaceManager"
import type { WorkspaceExercise } from "../../api/workspaceManager"
import { ExerciseStatus } from "../../api/workspaceManager"
import { revealExerciseInSidebar } from "../../commands/revealExerciseInSidebar"
import type { UserData } from "../../config/userdata"
import { registeredSidebar } from "../../ui/sidebar/sidebarView"
import { SIDEBAR_VIEW_ID } from "../../ui/sidebar/viewId"
import { idOfMoocCourse, idOfMoocExercise } from "../fixtures/identifiers"
import { createMockActionContext } from "../mocks/actionContext"

vi.mock("../../ui/sidebar/sidebarView", () => ({ registeredSidebar: vi.fn() }))

const exercise: WorkspaceExercise = {
  id: idOfMoocExercise("ex"),
  courseId: idOfMoocCourse("course"),
  backend: "mooc",
  courseSlug: "course",
  exerciseSlug: "ex",
  status: ExerciseStatus.Open,
  uri: vscode.Uri.file("/tmc/course/ex"),
}

function contextOf(isCourseStored: boolean) {
  return createMockActionContext({
    startup: {
      userData: {
        getCourse: () => (isCourseStored ? Ok({}) : { ok: false }),
      } as unknown as UserData,
      workspaceManager: {
        activeExercise: exercise,
        getExerciseContaining: () => exercise,
      } as unknown as WorkspaceManager,
    },
  })
}

suite("revealExerciseInSidebar", function () {
  let executeCommand: ReturnType<typeof vi.spyOn>

  beforeEach(function () {
    executeCommand = vi.spyOn(vscode.commands, "executeCommand").mockResolvedValue(undefined)
  })

  afterEach(function () {
    vi.restoreAllMocks()
  })

  test("shows the exercise's course in the sidebar, on that exercise", async function () {
    const sidebar = { revealExercise: vi.fn(async () => {}) }
    vi.mocked(registeredSidebar).mockReturnValue(sidebar as never)

    await revealExerciseInSidebar(contextOf(true), exercise.uri)

    expect(sidebar.revealExercise).toHaveBeenCalledExactlyOnceWith(exercise.courseId, exercise.id)
  })

  test("takes the active editor's exercise when given no resource", async function () {
    const sidebar = { revealExercise: vi.fn(async () => {}) }
    vi.mocked(registeredSidebar).mockReturnValue(sidebar as never)

    await revealExerciseInSidebar(contextOf(true), undefined)

    expect(sidebar.revealExercise).toHaveBeenCalledOnce()
  })

  test("only focuses the sidebar for a course that is no longer stored", async function () {
    const sidebar = { revealExercise: vi.fn() }
    vi.mocked(registeredSidebar).mockReturnValue(sidebar as never)

    await revealExerciseInSidebar(contextOf(false), exercise.uri)

    expect(sidebar.revealExercise).not.toHaveBeenCalled()
    expect(executeCommand).toHaveBeenCalledExactlyOnceWith(`${SIDEBAR_VIEW_ID}.focus`)
  })

  test("falls back to focusing the view before the sidebar exists", async function () {
    vi.mocked(registeredSidebar).mockReturnValue(undefined)

    await revealExerciseInSidebar(contextOf(true), exercise.uri)

    expect(executeCommand).toHaveBeenCalledExactlyOnceWith(`${SIDEBAR_VIEW_ID}.focus`)
  })
})
