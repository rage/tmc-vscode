import * as fs from "fs"
import * as path from "path"

import { Err, Ok } from "ts-results"
import type { Mock } from "vitest"
import * as vscode from "vscode"

import {
  findExerciseProgramFile,
  findExerciseSourceFile,
  findMainSourceFile,
  findPythonProgramFile,
  forgetExerciseSourceFiles,
  isProgramCandidate,
  mainBlockLine,
} from "../../actions/findExerciseSourceFile"
import { fingerprintStudentFiles } from "../../actions/keptCopies"
import type { ReadyActionContext } from "../../actions/types"
import type Langs from "../../api/langs"
import { createMockActionContext } from "../mocks/actionContext"
import { makeTmpDirs } from "../utils"

suite("findMainSourceFile", function () {
  test("picks the student's Python module, not the tests or the package marker", async function () {
    const root = makeTmpDirs({
      "src/__init__.py": "",
      "src/arithmetics.py": "",
      "test/test_arithmetics.py": "",
      "tmc/points.py": "",
    })

    expect(await findMainSourceFile(root, ["src"])).toBe(path.join(root, "src/arithmetics.py"))
  })

  test("goes down a Maven source tree", async function () {
    const root = makeTmpDirs({
      "src/main/java/fi/mooc/Program.java": "",
      "src/test/java/fi/mooc/ProgramTest.java": "",
      "pom.xml": "",
    })

    expect(await findMainSourceFile(root, ["src/main"])).toBe(
      path.join(root, "src/main/java/fi/mooc/Program.java"),
    )
  })

  test("prefers the least nested file, then the first by name", async function () {
    const root = makeTmpDirs({
      "src/deep/helper.c": "",
      "src/source.c": "",
      "src/main.c": "",
    })

    expect(await findMainSourceFile(root, ["src"])).toBe(path.join(root, "src/main.c"))
  })

  test("takes a student path naming a file as it is", async function () {
    const root = makeTmpDirs({ "solution.py": "", "src/other.py": "" })

    expect(await findMainSourceFile(root, ["solution.py", "src"])).toBe(
      path.join(root, "solution.py"),
    )
  })

  test("finds nothing in an exercise without source files", async function () {
    const root = makeTmpDirs({ "src/data.txt": "", "README.md": "" })

    expect(await findMainSourceFile(root, ["src", "missing"])).toBeUndefined()
  })
})

suite("findExerciseSourceFile", function () {
  let root: string
  let actionContext: ReadyActionContext
  let getStudentFilePaths: Mock<Langs["getStudentFilePaths"]>

  function find(): Promise<string | undefined> {
    return findExerciseSourceFile(actionContext, {
      uri: vscode.Uri.file(root),
      exerciseSlug: "hello",
    })
  }

  beforeEach(function () {
    forgetExerciseSourceFiles()
    // As the Uri's fsPath, which lowercases a Windows drive letter.
    root = vscode.Uri.file(makeTmpDirs({ "src/hello.py": "", "src/zzz.py": "" })).fsPath
    getStudentFilePaths = vi.fn<Langs["getStudentFilePaths"]>(async () => Ok(["src"]))
    actionContext = createMockActionContext({
      startup: { langs: { getStudentFilePaths } as unknown as Langs },
    })
  })

  test("asks tmc-langs once per exercise while the file it found is there", async function () {
    expect(await find()).toBe(path.join(root, "src/hello.py"))
    expect(await find()).toBe(path.join(root, "src/hello.py"))

    expect(getStudentFilePaths).toHaveBeenCalledOnce()
  })

  test("looks again once told the exercise files changed, or the file is gone", async function () {
    await find()
    forgetExerciseSourceFiles()
    await find()
    fs.rmSync(path.join(root, "src/hello.py"))

    expect(await find()).toBe(path.join(root, "src/zzz.py"))
    // A gone file is looked for again among the student files already known.
    expect(getStudentFilePaths).toHaveBeenCalledTimes(2)
  })

  test("shares one tmc-langs run among the program, the source file and the kept copy", async function () {
    const exercise = { uri: vscode.Uri.file(root), exerciseSlug: "hello" }
    await Promise.all([
      find(),
      findExerciseProgramFile(actionContext, exercise),
      fingerprintStudentFiles(actionContext, exercise),
    ])

    expect(getStudentFilePaths).toHaveBeenCalledOnce()
  })

  test("asks tmc-langs again after it failed", async function () {
    getStudentFilePaths.mockResolvedValueOnce(Err(new Error("timed out")))
    await find()
    await find()

    expect(getStudentFilePaths).toHaveBeenCalledTimes(2)
  })

  test("keeps no answer found across a forget", async function () {
    let answer: (() => void) | undefined
    getStudentFilePaths.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          answer = () => resolve(Ok(["src"]))
        }),
    )
    const finding = find()
    await vi.waitFor(() => expect(answer).toBeDefined())
    forgetExerciseSourceFiles()
    answer?.()
    await finding
    await find()

    expect(getStudentFilePaths).toHaveBeenCalledTimes(2)
  })
})

const MAIN_BLOCK = 'def main():\n    pass\n\nif __name__ == "__main__":\n    main()\n'

suite("findPythonProgramFile", function () {
  test("prefers the file with a main block over the main source file", async function () {
    const root = makeTmpDirs({
      "src/a_helpers.py": "def helper(): pass\n",
      "src/program.py": MAIN_BLOCK,
      "test/test_program.py": MAIN_BLOCK,
    })

    expect(await findPythonProgramFile(root, ["src"])).toBe(path.join(root, "src/program.py"))
  })

  test("falls back to the main Python source file when no file has a main block", async function () {
    const root = makeTmpDirs({ "src/deep/b.py": "", "src/a.py": "print(1)\n", "src/a.txt": "" })

    expect(await findPythonProgramFile(root, ["src"])).toBe(path.join(root, "src/a.py"))
  })

  test("finds nothing without a Python file", async function () {
    const root = makeTmpDirs({ "src/Main.java": "" })

    expect(await findPythonProgramFile(root, ["src"])).toBeUndefined()
  })
})

suite("findExerciseProgramFile", function () {
  test("asks tmc-langs once per exercise, and falls back to the default folders", async function () {
    forgetExerciseSourceFiles()
    const root = vscode.Uri.file(makeTmpDirs({ "src/main.py": MAIN_BLOCK })).fsPath
    const getStudentFilePaths = vi.fn<Langs["getStudentFilePaths"]>(async () => Ok(["missing"]))
    const actionContext = createMockActionContext({
      startup: { langs: { getStudentFilePaths } as unknown as Langs },
    })
    const exercise = { uri: vscode.Uri.file(root), exerciseSlug: "main" }

    expect(await findExerciseProgramFile(actionContext, exercise)).toBe(
      path.join(root, "src/main.py"),
    )
    await findExerciseProgramFile(actionContext, exercise)

    expect(getStudentFilePaths).toHaveBeenCalledOnce()
  })
})

suite("mainBlockLine", function () {
  test("finds the block in either quote style, by its 0-based line", function () {
    expect(mainBlockLine(MAIN_BLOCK)).toBe(3)
    expect(mainBlockLine("if __name__=='__main__':\n  pass")).toBe(0)
  })

  test("ignores an indented, commented or mismatched one", function () {
    expect(mainBlockLine('  if __name__ == "__main__":\n')).toBeUndefined()
    expect(mainBlockLine('# if __name__ == "__main__":\n')).toBeUndefined()
    expect(mainBlockLine("if __name__ == \"__main__':\n")).toBeUndefined()
  })
})

suite("isProgramCandidate", function () {
  const root = path.join(path.sep, "exercises", "hello")

  test("takes a student's Python file", function () {
    expect(isProgramCandidate(root, path.join(root, "src", "hello.py"))).toBe(true)
    expect(isProgramCandidate(root, path.join(root, "hello.py"))).toBe(true)
  })

  test("leaves out tests, tooling, other languages and files outside the exercise", function () {
    for (const file of [
      path.join(root, "test", "test_hello.py"),
      path.join(root, "src", "test_hello.py"),
      path.join(root, "tmc", "points.py"),
      path.join(root, ".venv", "lib.py"),
      path.join(root, "src", "Hello.java"),
      path.join(path.sep, "elsewhere", "hello.py"),
    ]) {
      expect(isProgramCandidate(root, file), file).toBe(false)
    }
  })
})
