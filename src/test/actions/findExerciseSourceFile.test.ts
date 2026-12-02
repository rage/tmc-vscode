import * as fs from "fs"
import * as path from "path"

import { Err, Ok } from "ts-results"
import type { Mock } from "vitest"
import * as vscode from "vscode"

import {
  findExerciseSourceFile,
  findMainSourceFile,
  forgetExerciseSourceFiles,
} from "../../actions/findExerciseSourceFile"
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
    expect(getStudentFilePaths).toHaveBeenCalledTimes(3)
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
