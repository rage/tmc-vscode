import * as fs from "fs"
import * as path from "path"

import { Err, Ok } from "ts-results"
import { vi } from "vitest"
import * as vscode from "vscode"

import type { ReadyActionContext } from "../../actions/types"
import { langsError } from "../../api/langsErrors"
import {
  handOverExercises,
  handOverExercisesOnAccountChange,
} from "../../commands/handOverExercises"
import type Resources from "../../config/resources"
import { submissionViews } from "../../ui/submissionViews"
import { idOfMoocExercise } from "../fixtures/identifiers"
import { createMockActionContext } from "../mocks/actionContext"
import { createDialogMock } from "../mocks/dialog"
import { makeTmpDirs } from "../utils"

/** Moves every entry of `from` into `to`, as tmc-langs' set-aside and restore do. */
function moveEntries(from: string, to: string): void {
  fs.mkdirSync(to, { recursive: true })
  for (const entry of fs.readdirSync(from)) {
    fs.renameSync(path.join(from, entry), path.join(to, entry))
  }
}

function startSessionOf(context: ReadyActionContext, accountId: string): void {
  Object.assign(context.authState, { session: { kind: "mooc", account: { id: accountId } } })
}

function setUp(
  loggedInAs: string | undefined,
  answer: boolean | undefined,
): { context: ReadyActionContext; projectsDirectory: string } {
  const root = makeTmpDirs({ "vscode/mooc/course/exercise/src/main.py": "student A's work" })
  const projectsDirectory = path.join(root, "vscode")
  const base = createMockActionContext({
    startup: {
      langs: {
        getMoocAccountId: vi.fn(async () => Ok(loggedInAs)),
        listLocalExercises: async () => Ok([]),
        listSettings: async () => Ok({}),
        setProjectsAside: async (folder: string) => {
          moveEntries(projectsDirectory, folder)
          return Ok.EMPTY
        },
        restoreProjects: async (folder: string) => {
          const [clash] = fs.readdirSync(projectsDirectory)
          if (clash !== undefined) {
            return Err(
              langsError({ kind: "projects-restore-conflict", path: clash }, "", "", undefined),
            )
          }
          moveEntries(folder, projectsDirectory)
          fs.rmdirSync(folder)
          return Ok.EMPTY
        },
      } as never,
      resources: { projectsDirectory } as Resources,
      userData: {
        getCourses: () => [],
        takeAllCourses: vi.fn(async () => Ok({ courses: [], mooc_courses: [] })),
        restoreCourses: vi.fn(async () => Ok.EMPTY),
      } as never,
      workspaceManager: {
        getExercises: () => [{}],
        setExercises: async () => Ok.EMPTY,
      } as never,
    },
  })
  const [dialog] = createDialogMock()
  vi.mocked(dialog.choose).mockResolvedValue(answer as never)
  return { context: { ...base, dialog }, projectsDirectory }
}

/** Opens one editor tab per path, each document saved unless listed in `unsaved`. */
function openEditors(
  paths: string[],
  { unsaved = [], isClosed = true }: { unsaved?: string[]; isClosed?: boolean } = {},
): { close: ReturnType<typeof vi.fn>; saved: string[] } {
  const saved: string[] = []
  const documents = paths.map((fsPath) => ({
    uri: vscode.Uri.file(fsPath),
    isDirty: unsaved.includes(fsPath),
    save: vi.fn(async () => {
      fs.writeFileSync(fsPath, "unsaved edit")
      saved.push(fsPath)
      return true
    }),
  }))
  Object.defineProperty(vscode.workspace, "textDocuments", {
    value: documents,
    configurable: true,
  })
  const close = vi.fn(async () => isClosed)
  Object.defineProperty(vscode.window, "tabGroups", {
    value: {
      all: [{ viewColumn: 1, tabs: documents.map(({ uri }) => ({ input: { uri } })) }],
      close,
    },
    configurable: true,
  })
  return { close, saved }
}

afterEach(function () {
  openEditors([])
})

suite("handOverExercises", function () {
  test("the first login records its account as the exercises' owner, asking nothing", async function () {
    const { context } = setUp("user-a", true)

    await handOverExercises(context)

    expect(context.dialog.choose).not.toHaveBeenCalled()
    expect(context.startup.accountHandover.exercisesAccountIds).toEqual(["user-a"])
  })

  test("the same account logging in again is asked nothing", async function () {
    const { context } = setUp("user-a", true)
    await context.startup.accountHandover.setExercisesAccountIds(["user-a"])

    await handOverExercises(context)

    expect(context.dialog.choose).not.toHaveBeenCalled()
  })

  test("another account can move the previous one's exercises aside, and its panels close", async function () {
    const { context, projectsDirectory } = setUp("user-b", true)
    await context.startup.accountHandover.setExercisesAccountIds(["user-a"])
    await context.startup.keptCopies.recordPaste(idOfMoocExercise("e1"), {
      fingerprint: "abc",
      link: "https://paste/1",
    })
    const cleared = vi.fn()
    const subscription = submissionViews.onDidClear(cleared)
    onTestFinished(() => subscription.dispose())

    await handOverExercises(context)

    expect(cleared).toHaveBeenCalledOnce()
    expect(fs.readdirSync(projectsDirectory)).toEqual([])
    const [moved] = fs
      .readdirSync(path.dirname(projectsDirectory))
      .filter((entry) => entry.startsWith("vscode-moved-"))
    expect(
      fs.readFileSync(
        path.join(path.dirname(projectsDirectory), moved ?? "", "mooc/course/exercise/src/main.py"),
        "utf8",
      ),
    ).toBe("student A's work")
    expect(context.startup.keptCopies.pasteLink(idOfMoocExercise("e1"), "abc")).toBeUndefined()
    expect(context.startup.accountHandover.exercisesAccountIds).toEqual(["user-b"])
  })

  test("moving the exercises aside saves and closes their editors first", async function () {
    const { context, projectsDirectory } = setUp("user-b", true)
    await context.startup.accountHandover.setExercisesAccountIds(["user-a"])
    const source = path.join(projectsDirectory, "mooc/course/exercise/src/main.py")
    const outside = path.join(path.dirname(projectsDirectory), "notes.py")
    const { close, saved } = openEditors([source, outside], { unsaved: [source, outside] })

    await handOverExercises(context)

    expect(saved).toEqual([source])
    const closed = (close.mock.lastCall?.[0] ?? []) as { input: { uri: vscode.Uri } }[]
    expect(closed.map(({ input }) => input.uri.fsPath)).toEqual([vscode.Uri.file(source).fsPath])
    const [moved] = context.startup.accountHandover.movedAside
    expect(
      fs.readFileSync(path.join(moved?.folder ?? "", "mooc/course/exercise/src/main.py"), "utf8"),
    ).toBe("unsaved edit")
  })

  test("an editor left open keeps the exercises where they are", async function () {
    const { context, projectsDirectory } = setUp("user-b", true)
    await context.startup.accountHandover.setExercisesAccountIds(["user-a"])
    openEditors([path.join(projectsDirectory, "mooc/course/exercise/src/main.py")], {
      isClosed: false,
    })

    await handOverExercises(context)

    expect(fs.readdirSync(projectsDirectory)).toEqual(["mooc"])
    expect(context.startup.accountHandover.movedAside).toEqual([])
    expect(context.startup.accountHandover.exercisesAccountIds).toEqual(["user-a"])
    expect(context.startup.userData.takeAllCourses).not.toHaveBeenCalled()
  })

  test("another account may keep the exercises, which stay the first one's too", async function () {
    const { context, projectsDirectory } = setUp("user-b", false)
    await context.startup.accountHandover.setExercisesAccountIds(["user-a"])

    await handOverExercises(context)

    expect(fs.readdirSync(projectsDirectory)).toEqual(["mooc"])
    expect(context.startup.accountHandover.exercisesAccountIds).toEqual(["user-a", "user-b"])
  })

  test("the first account logging in again after another kept the exercises is asked nothing", async function () {
    const { context } = setUp("user-a", true)
    await context.startup.accountHandover.setExercisesAccountIds(["user-a", "user-b"])

    await handOverExercises(context)

    expect(context.dialog.choose).not.toHaveBeenCalled()
  })

  test("exercises moved aside come back when their account logs in again", async function () {
    const { context, projectsDirectory } = setUp("user-b", true)
    await context.startup.accountHandover.setExercisesAccountIds(["user-a"])
    await handOverExercises(context)
    expect(fs.readdirSync(projectsDirectory)).toEqual([])
    vi.mocked(context.startup.langs.getMoocAccountId).mockResolvedValue(Ok("user-a"))
    vi.mocked(context.dialog.choose).mockClear()
    context.startup.workspaceManager.getExercises = () => []

    await handOverExercises(context)

    expect(context.dialog.choose).not.toHaveBeenCalled()
    expect(
      fs.readFileSync(path.join(projectsDirectory, "mooc/course/exercise/src/main.py"), "utf8"),
    ).toBe("student A's work")
    expect(context.startup.accountHandover.movedAside).toEqual([])
    expect(context.startup.accountHandover.exercisesAccountIds).toEqual(["user-a"])
    expect(context.dialog.notification).toHaveBeenLastCalledWith(
      "Brought back your exercises that another login moved aside.",
    )
    expect(context.startup.userData.takeAllCourses).toHaveBeenCalledOnce()
    expect(context.startup.userData.restoreCourses).toHaveBeenCalledWith({
      courses: [],
      mooc_courses: [],
    })
  })

  test("bringing exercises back keeps the exercises folder itself, which tmc-langs may recreate meanwhile", async function () {
    const { context, projectsDirectory } = setUp("user-b", true)
    await context.startup.accountHandover.setExercisesAccountIds(["user-a"])
    await handOverExercises(context)
    const folderBefore = fs.statSync(projectsDirectory).ino
    vi.mocked(context.startup.langs.getMoocAccountId).mockResolvedValue(Ok("user-a"))
    context.startup.workspaceManager.getExercises = () => []

    await handOverExercises(context)

    expect(fs.statSync(projectsDirectory).ino).toBe(folderBefore)
    expect(fs.readdirSync(projectsDirectory)).toEqual(["mooc"])
    expect(
      fs.readdirSync(path.dirname(projectsDirectory)).filter((entry) => entry.includes("-moved-")),
    ).toEqual([])
  })

  test("exercises moved aside stay where they are while the exercises folder has files", async function () {
    const { context, projectsDirectory } = setUp("user-b", true)
    await context.startup.accountHandover.setExercisesAccountIds(["user-a"])
    await handOverExercises(context)
    fs.writeFileSync(path.join(projectsDirectory, "notes.txt"), "user-b's")
    vi.mocked(context.startup.langs.getMoocAccountId).mockResolvedValue(Ok("user-a"))
    context.startup.workspaceManager.getExercises = () => []

    await handOverExercises(context)

    expect(fs.readdirSync(projectsDirectory)).toEqual(["notes.txt"])
    const [moved] = context.startup.accountHandover.movedAside
    expect(moved?.accountIds).toEqual(["user-a"])
    expect(fs.existsSync(path.join(moved?.folder ?? "", "mooc"))).toBe(true)
    expect(vi.mocked(context.dialog.notification).mock.lastCall?.[0]).toContain(moved?.folder)
  })

  test("a dismissed question is asked again at the next login", async function () {
    const { context } = setUp("user-b", undefined)
    await context.startup.accountHandover.setExercisesAccountIds(["user-a"])

    await handOverExercises(context)

    expect(context.startup.accountHandover.exercisesAccountIds).toEqual(["user-a"])
  })

  test("an account courses.mooc.fi could not name changes nothing", async function () {
    const { context } = setUp(undefined, true)
    await context.startup.accountHandover.setExercisesAccountIds(["user-a"])

    await handOverExercises(context)

    expect(context.dialog.choose).not.toHaveBeenCalled()
    expect(context.startup.accountHandover.exercisesAccountIds).toEqual(["user-a"])
  })
  test("an account change checks the account it names without asking for it again", async function () {
    const { context } = setUp("user-named", true)
    const getAccountId = vi.mocked(context.startup.langs.getMoocAccountId)
    startSessionOf(context, "user-named")

    await handOverExercisesOnAccountChange(context, "user-named")

    expect(getAccountId).not.toHaveBeenCalled()
    expect(context.startup.accountHandover.exercisesAccountIds).toEqual(["user-named"])
  })
  test("an account change is dropped once the session belongs to someone else", async function () {
    const { context } = setUp("user-old", true)
    startSessionOf(context, "user-new")

    await handOverExercisesOnAccountChange(context, "user-old")

    expect(context.startup.accountHandover.exercisesAccountIds).toEqual([])
  })
})
