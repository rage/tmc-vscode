import * as path from "path"

import { Ok } from "ts-results"
import * as vscode from "vscode"

import { forgetExerciseSourceFiles } from "../../actions/findExerciseSourceFile"
import type Langs from "../../api/langs"
import type WorkspaceManager from "../../api/workspaceManager"
import type { WorkspaceExercise } from "../../api/workspaceManager"
import { RunProgramCodeLensProvider } from "../../ui/runProgramCodeLens"
import { createMockActionContext } from "../mocks/actionContext"
import { makeTmpDirs } from "../utils"

const MAIN_BLOCK = 'print("hi")\n\nif __name__ == "__main__":\n    main()\n'

function lensesFor(files: Record<string, string>, opened: string): Promise<vscode.CodeLens[]> {
  forgetExerciseSourceFiles()
  const root = vscode.Uri.file(makeTmpDirs(files)).fsPath
  const exercise = { uri: vscode.Uri.file(root), exerciseSlug: "hello" } as WorkspaceExercise
  const provider = new RunProgramCodeLensProvider(
    createMockActionContext({
      startup: {
        langs: { getStudentFilePaths: async () => Ok(["src"]) } as unknown as Langs,
        workspaceManager: {
          getExerciseContaining: () => exercise,
        } as unknown as WorkspaceManager,
      },
    }),
  )
  const document = {
    uri: vscode.Uri.file(path.join(root, opened)),
    getText: () => files[opened] ?? "",
  } as vscode.TextDocument
  return Promise.resolve(provider.provideCodeLenses(document))
}

suite("RunProgramCodeLensProvider", function () {
  test("puts Run above the main block", async function () {
    const lenses = await lensesFor({ "src/hello.py": MAIN_BLOCK }, "src/hello.py")

    expect(lenses).toHaveLength(1)
    expect(lenses[0]?.range.start.line).toBe(2)
    expect(lenses[0]?.command).toMatchObject({ command: "tmc.runProgram" })
  })

  test("puts it on the first line of the program file when it has no main block", async function () {
    const lenses = await lensesFor({ "src/hello.py": "print(1)\n" }, "src/hello.py")

    expect(lenses.map((lens) => lens.range.start.line)).toEqual([0])
  })

  test("offers nothing on a file that is not the program", async function () {
    const files = { "src/hello.py": MAIN_BLOCK, "src/helpers.py": "def f(): pass\n" }

    expect(await lensesFor(files, "src/helpers.py")).toEqual([])
  })

  test("offers nothing on a test file, even one with a main block", async function () {
    const files = { "src/hello.py": "print(1)\n", "test/test_hello.py": MAIN_BLOCK }

    expect(await lensesFor(files, "test/test_hello.py")).toEqual([])
  })
})
