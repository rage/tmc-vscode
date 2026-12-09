import { Ok } from "ts-results"
import * as vscode from "vscode"

import type {
  ExerciseIdentifier,
  Panel,
  SubmissionSizeEntry,
  SubmissionSizeReport,
} from "../../../shared/lib"
import type { ReadyActionContext } from "../../actions/types"
import type Langs from "../../api/langs"
import type WorkspaceManager from "../../api/workspaceManager"
import { miscHandlers } from "../../panels/handlers/misc"
import { submissionSizeHandlers } from "../../panels/handlers/submissionSize"
import type { PanelHost } from "../../panels/router"
import { idOfTmcExercise } from "../fixtures/identifiers"
import { createMockActionContext } from "../mocks/actionContext"
import { createDialogMock } from "../mocks/dialog"

const EXERCISE_ID = idOfTmcExercise(1)
const SHOWN: Extract<Panel, { type: "SubmissionSize" }> = {
  id: 9,
  type: "SubmissionSize",
  exerciseId: EXERCISE_ID,
  exerciseName: "hello",
  isSubmitBlocked: false,
}
const SOURCE = { id: SHOWN.id, type: SHOWN.type }
const ON_DISK = { id: EXERCISE_ID, uri: vscode.Uri.file("/exercises/hello") }

function file(path: string, bytes: number): SubmissionSizeEntry {
  return {
    name: path.split("/").at(-1) ?? path,
    path,
    isFolder: false,
    bytes,
    fileCount: 1,
    children: [],
  }
}

const REPORT: SubmissionSizeReport = {
  totalBytes: 2_000_300,
  limitBytes: 1_000_000,
  isOverLimit: true,
  isLimitFromCourse: false,
  root: {
    name: "hello",
    path: "",
    isFolder: true,
    bytes: 2_000_300,
    fileCount: 2,
    children: [
      {
        name: "data",
        path: "data",
        isFolder: true,
        bytes: 2_000_000,
        fileCount: 1,
        children: [file("data/big.py", 2_000_000)],
      },
      file("main.py", 300),
    ],
  },
}

function host(route: Panel | undefined = SHOWN): PanelHost {
  return {
    name: "Side webview",
    route,
    isVisible: true,
    cliFolder: "/cli",
    post: vi.fn(),
    closeSidePanel: vi.fn(),
    close: vi.fn(),
    showBeside: vi.fn(),
  }
}

function context(isConfirmed = true): ReadyActionContext {
  const [dialog, dialogValues] = createDialogMock()
  dialogValues.confirmation = isConfirmed
  const actionContext = createMockActionContext({
    startup: {
      langs: { getSubmissionSize: vi.fn(async () => Ok(REPORT)) } as unknown as Langs,
      workspaceManager: {
        getExercise: (id: ExerciseIdentifier) =>
          id.kind === "tmc" && id.data.tmcExerciseId === 1 ? ON_DISK : undefined,
      } as unknown as WorkspaceManager,
    },
  })
  return { ...actionContext, dialog }
}

async function deletePath(
  actionContext: ReadyActionContext,
  path: string,
  shown: Panel | undefined = SHOWN,
): Promise<Awaited<ReturnType<typeof submissionSizeHandlers.deleteSubmittedPath.handle>>> {
  return submissionSizeHandlers.deleteSubmittedPath.handle(
    { type: "deleteSubmittedPath", requestId: 1, sourcePanel: SOURCE, path },
    { host: host(shown), actionContext },
  )
}

suite("the submission size screen's messages", function () {
  let deleted: vscode.Uri[]

  beforeEach(function () {
    deleted = []
    vi.spyOn(vscode.workspace.fs, "delete").mockImplementation(async (uri) => {
      deleted.push(uri)
    })
  })

  test("measures the exercise the screen shows", async function () {
    const actionContext = context()

    const measured = await submissionSizeHandlers.requestSubmissionSize.handle(
      { type: "requestSubmissionSize", requestId: 1, sourcePanel: SOURCE },
      { host: host(), actionContext },
    )

    expect(measured.unwrap()).toBe(REPORT)
    expect(actionContext.startup.langs.getSubmissionSize).toHaveBeenCalledWith(ON_DISK.uri.fsPath)
  })

  test("a screen no longer shown measures nothing", async function () {
    const actionContext = context()

    const measured = await submissionSizeHandlers.requestSubmissionSize.handle(
      { type: "requestSubmissionSize", requestId: 1, sourcePanel: SOURCE },
      { host: host({ ...SHOWN, id: 10 }), actionContext },
    )

    expect(measured.err).toBe(true)
    expect(actionContext.startup.langs.getSubmissionSize).not.toHaveBeenCalled()
  })

  test("deletes a submitted folder from disk once the student confirms", async function () {
    const actionContext = context()

    const outcome = await deletePath(actionContext, "data")

    expect(outcome.unwrap()).toBe("deleted")
    expect(actionContext.dialog.confirm).toHaveBeenCalledExactlyOnceWith("Delete data?", {
      confirmLabel: "Delete",
      detail:
        "The folder holds 1 submitted file (2 MB). Everything in it is deleted from this " +
        "computer, also files that are not submitted. This cannot be undone.",
    })
    expect(deleted.map((uri) => uri.fsPath)).toEqual([
      vscode.Uri.file("/exercises/hello/data").fsPath,
    ])
    expect(vscode.workspace.fs.delete).toHaveBeenCalledWith(expect.anything(), {
      recursive: true,
      useTrash: false,
    })
  })

  test("deletes nothing when the student cancels", async function () {
    const outcome = await deletePath(context(false), "main.py")

    expect(outcome.unwrap()).toBe("cancelled")
    expect(deleted).toEqual([])
  })

  test.each([
    ["the exercise folder", ""],
    ["a path outside the exercise", "../other"],
    ["a file that is not submitted", "test/test_main.py"],
  ])("never deletes %s", async function (_what, path) {
    const actionContext = context()

    const outcome = await deletePath(actionContext, path)

    expect(outcome.err).toBe(true)
    expect(actionContext.dialog.confirm).not.toHaveBeenCalled()
    expect(deleted).toEqual([])
  })

  test("a failed delete is the reply's error", async function () {
    vi.mocked(vscode.workspace.fs.delete).mockRejectedValueOnce(new Error("EBUSY"))

    const outcome = await deletePath(context(), "main.py")

    expect(outcome.err).toBe(true)
  })

  test("an exercise command from the screen runs on its exercise", async function () {
    const executeCommand = vi.spyOn(vscode.commands, "executeCommand").mockResolvedValue(undefined)

    miscHandlers.runCommand.handle(
      { type: "runCommand", command: "tmc.submitExercise" },
      { host: host(), actionContext: context() },
    )
    miscHandlers.runCommand.handle(
      { type: "runCommand", command: "tmc.showSubmissionSize" },
      { host: host({ ...SHOWN, exerciseId: idOfTmcExercise(2) }), actionContext: context() },
    )

    expect(executeCommand.mock.calls).toEqual([
      ["tmc.submitExercise", ON_DISK.uri],
      ["tmc.showSubmissionSize"],
    ])
  })
})
