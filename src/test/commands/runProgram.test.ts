import * as path from "path"

import { Ok } from "ts-results"
import { vi } from "vitest"
import * as vscode from "vscode"

import { forgetExerciseSourceFiles } from "../../actions/findExerciseSourceFile"
import type { ReadyActionContext } from "../../actions/types"
import type Langs from "../../api/langs"
import type { WorkspaceExercise } from "../../api/workspaceManager"
import { ExerciseStatus } from "../../api/workspaceManager"
import { runProgram } from "../../commands"
import { WorkspaceUntrustedError } from "../../errors"
import { runPythonProgram } from "../../window/programTerminal"
import { idOfTmcCourse, idOfTmcExercise } from "../fixtures/identifiers"
import { createMockActionContext } from "../mocks/actionContext"
import { createWorkspaceMangerMock } from "../mocks/workspaceManager"
import { restrictedTrustGate } from "../support/trustGate"
import { makeTmpDirs } from "../utils"

vi.mock("../../window/programTerminal", () => ({ runPythonProgram: vi.fn(async () => {}) }))
vi.mock("../../ui/courseWorkspace", () => ({ openCourseWorkspaceForCommand: async () => false }))

const MAIN_BLOCK = 'if __name__ == "__main__":\n    print(1)\n'

function contextFor(files: Record<string, string>): {
  context: ReadyActionContext
  exercise: WorkspaceExercise
} {
  forgetExerciseSourceFiles()
  const exercise: WorkspaceExercise = {
    id: idOfTmcExercise(1),
    courseId: idOfTmcCourse(1),
    backend: "tmc",
    courseSlug: "python-course",
    exerciseSlug: "hello",
    status: ExerciseStatus.Open,
    uri: vscode.Uri.file(vscode.Uri.file(makeTmpDirs(files)).fsPath),
  }
  const [workspaceManager, workspace] = createWorkspaceMangerMock()
  workspace.activeExercise = exercise
  workspace.getExerciseByPath = exercise
  const context = createMockActionContext({
    startup: {
      langs: { getStudentFilePaths: async () => Ok(["src"]) } as unknown as Langs,
      workspaceManager,
    },
  })
  return { context, exercise }
}

suite("runProgram command", function () {
  afterEach(function () {
    vi.mocked(runPythonProgram).mockClear()
  })

  test("runs the exercise's program file", async function () {
    const { context, exercise } = contextFor({ "src/a.py": "", "src/main.py": MAIN_BLOCK })

    await runProgram(context, undefined)

    expect(runPythonProgram).toHaveBeenCalledExactlyOnceWith(
      exercise.uri,
      vscode.Uri.file(path.join(exercise.uri.fsPath, "src/main.py")),
      "hello",
    )
  })

  test("runs the file it was given when that has a main block of its own", async function () {
    const { context, exercise } = contextFor({ "src/a.py": MAIN_BLOCK, "src/b.py": MAIN_BLOCK })
    const given = vscode.Uri.file(path.join(exercise.uri.fsPath, "src/b.py"))

    await runProgram(context, given)

    expect(vi.mocked(runPythonProgram).mock.calls[0]?.[1].fsPath).toBe(given.fsPath)
  })

  test("refuses an exercise not in Python", async function () {
    const { context } = contextFor({ "pom.xml": "", "src/Main.java": "" })

    await runProgram(context, undefined)

    expect(runPythonProgram).not.toHaveBeenCalled()
    expect(context.dialog.reportError).toHaveBeenCalledWith(
      "Running the program failed.",
      expect.objectContaining({ message: "Run Program runs only Python exercises." }),
    )
  })

  test("runs nothing in Restricted Mode", async function () {
    const { context } = contextFor({ "src/main.py": MAIN_BLOCK })
    context.startup.trustGate = restrictedTrustGate().trustGate

    await runProgram(context, undefined)

    expect(runPythonProgram).not.toHaveBeenCalled()
    expect(context.dialog.reportError).toHaveBeenCalledWith(
      "Running the program failed.",
      expect.any(WorkspaceUntrustedError),
    )
  })
})
