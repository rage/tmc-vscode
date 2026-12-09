import { vi } from "vitest"
import * as vscode from "vscode"

import type { LocalCourseData } from "../../../shared/lib"
import { makeMoocKind } from "../../../shared/lib"
import * as aiRestriction from "../../api/aiRestriction"
import type { AiRestrictionLapse } from "../../api/aiRestriction"
import {
  AiUseGate,
  enabledAiExtensions,
  settingFeatureName,
  warnOfUnwritableWorkspaceFile,
} from "../../api/aiUseGate"
import { AI_OFF_SETTINGS } from "../../config/constants"
import { AiUseRefusedError, presentationFor, SHOW_AI_USE_PROBLEM_COMMAND } from "../../errors"
import { Logger } from "../../utilities"
import { idOfMoocCourse } from "../fixtures/identifiers"

const COURSE = makeMoocKind({
  id: "instance-1",
  name: "python-course",
  title: "Python Course",
}) as unknown as LocalCourseData
const EXERCISE_FOLDER = vscode.Uri.file("/tmc/projects/python-course/loops")
const WORKSPACE_FILE = vscode.Uri.file("/tmc/workspaces/python-course.code-workspace")

const vscodeModule = vscode as unknown as { extensions: typeof vscode.extensions }

function withEnabledExtensions(ids: string[]): void {
  Object.defineProperty(vscodeModule, "extensions", {
    value: { all: ids.map((id) => ({ id })) },
    configurable: true,
  })
}

function gateWith(lapse: AiRestrictionLapse | undefined): {
  gate: AiUseGate
  enforce: ReturnType<typeof vi.fn>
} {
  const enforce = vi.fn(async () => lapse)
  return { gate: new AiUseGate({ enforce }), enforce }
}

async function refusalOf(gate: AiUseGate): Promise<AiUseRefusedError | undefined> {
  return gate.refusal(COURSE, EXERCISE_FOLDER)
}

beforeEach(function () {
  withEnabledExtensions([])
  vi.spyOn(Logger, "info").mockImplementation(() => undefined)
  vi.spyOn(vscode.commands, "executeCommand").mockResolvedValue(undefined)
})

afterEach(function () {
  vi.restoreAllMocks()
})

suite("settingFeatureName", function () {
  test("names the feature of every setting the course workspace turns off, never its key", function () {
    const unnamed = Object.keys(AI_OFF_SETTINGS).filter(
      (section) => settingFeatureName(section) === section,
    )
    expect(unnamed).toEqual([])
  })
})

suite("enabledAiExtensions", function () {
  test("finds the listed AI extensions this window runs, ignoring the case of their ids", function () {
    withEnabledExtensions(["ms-python.python", "saoudrizwan.claude-dev", "continue.continue"])

    expect(enabledAiExtensions()).toEqual([
      { id: "Continue.continue", name: "Continue" },
      { id: "saoudrizwan.claude-dev", name: "Cline" },
    ])
  })

  test("finds nothing when no listed extension runs", function () {
    withEnabledExtensions(["ms-python.python", "GitHub.copilot-chat"])

    expect(enabledAiExtensions()).toEqual([])
  })
})

suite("AiUseGate", function () {
  test("a course that allows AI goes ahead without checking anything", async function () {
    vi.spyOn(aiRestriction, "isAiAllowed").mockReturnValue(true)
    withEnabledExtensions(["saoudrizwan.claude-dev"])
    const { gate, enforce } = gateWith({ kind: "outsideCourseWorkspace" })

    await expect(refusalOf(gate)).resolves.toBeUndefined()

    expect(enforce).not.toHaveBeenCalled()
  })

  test("outside the course workspace, leads with where to run the exercise", async function () {
    const { gate } = gateWith({ kind: "outsideCourseWorkspace" })

    const refusal = await refusalOf(gate)

    expect(refusal?.message).toBe(
      "Open the Python Course course workspace to run tests and submit its exercises.",
    )
    expect(refusal?.remedyLabel).toBe("Open Course Workspace")
  })

  test("goes ahead while the restriction is in force and no AI extension runs", async function () {
    const { gate, enforce } = gateWith(undefined)

    await expect(refusalOf(gate)).resolves.toBeUndefined()

    expect(enforce).toHaveBeenCalledExactlyOnceWith(EXERCISE_FOLDER)
  })

  test("names every enabled AI extension and shows the first one in the Extensions view", async function () {
    withEnabledExtensions(["saoudrizwan.claude-dev", "anthropic.claude-code"])
    const { gate } = gateWith(undefined)

    const refusal = await refusalOf(gate)
    await gate.showProblem()

    expect(refusal?.message).toBe(
      "Claude Code and Cline must be turned off for this course. Disable them for this workspace" +
        " and try again.",
    )
    expect(refusal?.remedyLabel).toBe("Show Claude Code")
    expect(vscode.commands.executeCommand).toHaveBeenCalledExactlyOnceWith(
      "workbench.extensions.search",
      "@id:anthropic.claude-code",
    )
  })

  test("outside a course workspace, offers to open the course's", async function () {
    const gate = new AiUseGate(undefined)

    const refusal = await refusalOf(gate)
    await gate.showProblem()

    expect(refusal?.message).toContain("course workspace to run tests")
    expect(vscode.commands.executeCommand).toHaveBeenCalledExactlyOnceWith(
      "tmc.openCourseWorkspace",
      idOfMoocCourse("instance-1"),
    )
  })

  test("an unsaved workspace file is named, and opened", async function () {
    const showTextDocument = vi
      .spyOn(vscode.window, "showTextDocument")
      .mockResolvedValue(undefined as never)
    const { gate } = gateWith({
      kind: "workspaceFileUnwritable",
      file: WORKSPACE_FILE,
      problem: "unsaved",
      reason: "Unable to write into workspace settings because the file has unsaved changes.",
    })

    const refusal = await refusalOf(gate)
    await gate.showProblem()

    expect(refusal?.message).toBe(
      "TestMyCode could not update python-course.code-workspace: save or revert your changes to" +
        " it and try again.",
    )
    expect(refusal?.remedyLabel).toBe("Open python-course.code-workspace")
    expect(showTextDocument).toHaveBeenCalledExactlyOnceWith(WORKSPACE_FILE)
  })

  test("a read-only workspace file is named, and revealed", async function () {
    const { gate } = gateWith({
      kind: "workspaceFileUnwritable",
      file: WORKSPACE_FILE,
      problem: "readOnly",
      reason: "EACCES",
    })

    const refusal = await refusalOf(gate)
    await gate.showProblem()

    expect(refusal?.message).toBe(
      "TestMyCode could not update python-course.code-workspace: it is read-only. Make it" +
        " writable and try again.",
    )
    expect(vscode.commands.executeCommand).toHaveBeenCalledExactlyOnceWith(
      "revealFileInOS",
      WORKSPACE_FILE,
    )
  })

  test("any other refused write keeps VS Code's own reason out of the message", async function () {
    const { gate } = gateWith({
      kind: "workspaceFileUnwritable",
      file: WORKSPACE_FILE,
      problem: undefined,
      reason:
        "Unable to write into the workspace configuration file. Please open the file to correct errors/warnings in it and try again.",
    })

    const refusal = await refusalOf(gate)

    expect(refusal?.message).toBe(
      "TestMyCode could not update python-course.code-workspace. Try again.",
    )
  })

  test("a User setting that wins names its feature, and Fix Settings opens it without editing it", async function () {
    const getConfiguration = vi.spyOn(vscode.workspace, "getConfiguration")
    const { gate } = gateWith({
      kind: "settingOverridden",
      section: "editor.inlineSuggest.enabled",
      languageId: "python",
      source: { kind: "user" },
    })

    const refusal = await refusalOf(gate)
    await gate.showProblem()

    expect(refusal?.message).toBe(
      "Your User settings turn on inline suggestions, which this course does not allow.",
    )
    expect(refusal?.remedyLabel).toBe("Fix Settings")
    expect(getConfiguration).not.toHaveBeenCalled()
    expect(vscode.commands.executeCommand).toHaveBeenCalledExactlyOnceWith(
      "workbench.action.openSettingsJson",
    )
  })

  test("an exercise folder setting that wins is removed from that folder", async function () {
    const update = vi.fn(async () => {})
    vi.spyOn(vscode.workspace, "getConfiguration").mockReturnValue({
      update,
    } as unknown as vscode.WorkspaceConfiguration)
    const { gate } = gateWith({
      kind: "settingOverridden",
      section: "editor.inlineSuggest.enabled",
      languageId: "python",
      source: { kind: "folder", folder: EXERCISE_FOLDER },
    })

    await refusalOf(gate)
    await gate.showProblem()

    expect(update).toHaveBeenCalledExactlyOnceWith(
      "editor.inlineSuggest.enabled",
      undefined,
      vscode.ConfigurationTarget.WorkspaceFolder,
      true,
    )
  })

  test("an exercise folder setting VS Code will not remove names its file, and opens it", async function () {
    const showTextDocument = vi
      .spyOn(vscode.window, "showTextDocument")
      .mockResolvedValue(undefined as never)
    vi.spyOn(vscode.workspace, "getConfiguration").mockReturnValue({
      update: async () => {
        throw new Error("read-only")
      },
    } as unknown as vscode.WorkspaceConfiguration)
    const { gate } = gateWith({
      kind: "settingOverridden",
      section: "editor.inlineSuggest.enabled",
      languageId: undefined,
      source: { kind: "folder", folder: EXERCISE_FOLDER },
    })

    const refusal = await refusalOf(gate)
    await gate.showProblem()

    expect(refusal?.message).toBe(
      "loops/.vscode/settings.json turns on inline suggestions, which this course does not allow.",
    )
    expect(showTextDocument).toHaveBeenCalledExactlyOnceWith(
      vscode.Uri.joinPath(EXERCISE_FOLDER, ".vscode", "settings.json"),
    )
  })

  test("the restriction lapsing comes before an enabled extension", async function () {
    withEnabledExtensions(["saoudrizwan.claude-dev"])
    const gate = new AiUseGate(undefined)

    const refusal = await refusalOf(gate)

    expect(refusal?.message).not.toContain("Cline")
  })

  test("shows nothing once the latest check went ahead", async function () {
    withEnabledExtensions(["saoudrizwan.claude-dev"])
    const { gate } = gateWith(undefined)
    await refusalOf(gate)
    withEnabledExtensions([])
    await refusalOf(gate)

    await gate.showProblem()

    expect(vscode.commands.executeCommand).not.toHaveBeenCalled()
  })
})

suite("a refusal's presentation", function () {
  test("is its own sentence and its one remedy", function () {
    const refusal = new AiUseRefusedError("AI assistance must be off.", "Show Cline")

    expect(presentationFor(refusal)).toEqual({
      message: "AI assistance must be off.",
      actions: [{ label: "Show Cline", command: SHOW_AI_USE_PROBLEM_COMMAND }],
    })
  })

  test("has no button without a remedy", function () {
    expect(presentationFor(new AiUseRefusedError("AI assistance must be off.")).actions).toEqual([])
  })
})

suite("warnOfUnwritableWorkspaceFile", function () {
  test("warns that the settings were not applied, with a button that opens the file", async function () {
    const showTextDocument = vi
      .spyOn(vscode.window, "showTextDocument")
      .mockResolvedValue(undefined as never)
    const warningNotification = vi.fn(async () => undefined)

    await warnOfUnwritableWorkspaceFile(
      { warningNotification },
      { kind: "workspaceFileUnwritable", file: WORKSPACE_FILE, problem: "unsaved", reason: "" },
    )

    expect(warningNotification).toHaveBeenCalledExactlyOnceWith(
      "TestMyCode could not update python-course.code-workspace: save or revert your changes to" +
        " it and try again.",
      ["Open python-course.code-workspace", expect.any(Function)],
    )
    const [, [, open]] = warningNotification.mock.calls[0] as unknown as [
      string,
      [string, () => void],
    ]
    open()
    expect(showTextDocument).toHaveBeenCalledExactlyOnceWith(WORKSPACE_FILE)
  })

  test("an editor with AI built in is refused for a course that does not allow AI", async function () {
    const gate = new AiUseGate({ enforce: async () => undefined }, "Cursor")

    const refusal = await gate.refusal(COURSE, EXERCISE_FOLDER)

    expect(refusal?.message).toBe(
      "Cursor cannot be used for this course. Use Visual Studio Code or VSCodium.",
    )
  })
})
