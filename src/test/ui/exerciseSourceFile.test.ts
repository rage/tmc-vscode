import * as path from "path"

import type { Result } from "ts-results"
import { Err, Ok } from "ts-results"
import * as vscode from "vscode"

import type { ReadyActionContext } from "../../actions/types"
import type Langs from "../../api/langs"
import { showExerciseSourceFile } from "../../ui/exerciseSourceFile"
import * as sidebarView from "../../ui/sidebar/sidebarView"
import { createMockActionContext } from "../mocks/actionContext"
import { createSettingsMock } from "../mocks/settings"
import { makeTmpDirs } from "../utils"

function contextWith(
  getStudentFilePaths: () => Promise<Result<string[], Error>>,
  revealsInExplorer = false,
): ReadyActionContext {
  const [settings, values] = createSettingsMock()
  values.revealOpenedExerciseInExplorer = revealsInExplorer
  return {
    ...createMockActionContext({
      startup: { langs: { getStudentFilePaths } as unknown as Langs },
    }),
    settings,
  }
}

const WORKSPACE_FOLDER: vscode.WorkspaceFolder = {
  index: 0,
  name: "course",
  uri: vscode.Uri.file("/"),
}

suite("showExerciseSourceFile", function () {
  const initialTabGroups = vscode.window.tabGroups

  beforeEach(function () {
    vi.spyOn(vscode.window, "showTextDocument").mockResolvedValue({} as vscode.TextEditor)
    vi.spyOn(vscode.workspace, "getWorkspaceFolder").mockReturnValue(WORKSPACE_FOLDER)
  })

  afterEach(function () {
    vi.restoreAllMocks()
    Object.defineProperty(vscode.window, "tabGroups", {
      value: initialTabGroups,
      configurable: true,
    })
  })

  test("opens the main file of the student paths tmc-langs names", async function () {
    const root = makeTmpDirs({ "lib/solution.py": "", "src/other.py": "" })
    const context = contextWith(async () => Ok(["lib"]))

    const shown = await showExerciseSourceFile(context, {
      uri: vscode.Uri.file(root),
      exerciseSlug: "solution",
    })

    expect(shown).toBe(true)
    expect(vscode.window.showTextDocument).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        fsPath: vscode.Uri.file(path.join(root, "lib/solution.py")).fsPath,
      }),
      { preview: false, viewColumn: vscode.ViewColumn.One },
    )
  })

  test("falls back to the plugins' default folders when tmc-langs cannot say", async function () {
    const root = makeTmpDirs({ "src/main.py": "" })
    const context = contextWith(async () => Err(new Error("no plugin")))

    const shown = await showExerciseSourceFile(context, {
      uri: vscode.Uri.file(root),
      exerciseSlug: "main",
    })

    expect(shown).toBe(true)
    expect(vscode.window.showTextDocument).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ fsPath: vscode.Uri.file(path.join(root, "src/main.py")).fsPath }),
      { preview: false, viewColumn: vscode.ViewColumn.One },
    )
  })

  test("opens the file in the first group, not in the active one holding the results", async function () {
    const root = makeTmpDirs({ "src/main.py": "" })
    const code = { viewColumn: 1, tabs: [{ input: { uri: vscode.Uri.file("/other.py") } }] }
    const result = {
      viewColumn: 2,
      tabs: [{ input: { viewType: "mainThreadWebview-tmc.sidePanel" } }],
    }
    Object.defineProperty(vscode.window, "tabGroups", {
      value: { all: [code, result], activeTabGroup: result },
      configurable: true,
    })
    const context = contextWith(async () => Ok(["src"]))

    await showExerciseSourceFile(context, { uri: vscode.Uri.file(root), exerciseSlug: "main" })

    expect(vscode.window.showTextDocument).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ fsPath: vscode.Uri.file(path.join(root, "src/main.py")).fsPath }),
      { preview: false, viewColumn: 1 },
    )
  })

  test("focuses the tab already showing the file instead of opening another", async function () {
    const root = makeTmpDirs({ "src/main.py": "" })
    const file = vscode.Uri.file(path.join(root, "src/main.py"))
    const other = { viewColumn: 1, tabs: [{ input: { uri: vscode.Uri.file("/other.py") } }] }
    const showing = { viewColumn: 3, tabs: [{ input: { uri: file } }] }
    Object.defineProperty(vscode.window, "tabGroups", {
      value: { all: [other, showing], activeTabGroup: other },
      configurable: true,
    })
    const context = contextWith(async () => Ok(["src"]))

    await showExerciseSourceFile(context, { uri: vscode.Uri.file(root), exerciseSlug: "main" })

    expect(vscode.window.showTextDocument).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ fsPath: file.fsPath }),
      { preview: false, viewColumn: 3 },
    )
  })

  test("opens nothing for an exercise without source files", async function () {
    const root = makeTmpDirs({ "notes.txt": "" })
    const context = contextWith(async () => Ok(["."]))

    const shown = await showExerciseSourceFile(context, {
      uri: vscode.Uri.file(root),
      exerciseSlug: "notes",
    })

    expect(shown).toBe(false)
    expect(vscode.window.showTextDocument).not.toHaveBeenCalled()
  })

  test("a file the editor cannot show is not the open's failure", async function () {
    const root = makeTmpDirs({ "src/main.py": "" })
    vi.mocked(vscode.window.showTextDocument).mockRejectedValue(new Error("binary file"))
    const context = contextWith(async () => Ok(["src"]))

    const shown = await showExerciseSourceFile(context, {
      uri: vscode.Uri.file(root),
      exerciseSlug: "main",
    })

    expect(shown).toBe(false)
  })

  test("shows the file in a collapsed Explorer, then hands the focus back to the editor", async function () {
    const root = makeTmpDirs({ "src/main.py": "" })
    const executeCommand = vi.spyOn(vscode.commands, "executeCommand").mockResolvedValue(undefined)
    const context = contextWith(async () => Ok(["src"]), true)

    await showExerciseSourceFile(context, { uri: vscode.Uri.file(root), exerciseSlug: "main" })

    expect(executeCommand.mock.calls.map(([command]) => command)).toEqual([
      "workbench.view.explorer",
      "workbench.files.action.collapseExplorerFolders",
      "revealInExplorer",
      "workbench.action.focusActiveEditorGroup",
    ])
    expect(executeCommand).toHaveBeenCalledWith(
      "revealInExplorer",
      expect.objectContaining({ fsPath: vscode.Uri.file(path.join(root, "src/main.py")).fsPath }),
    )
    expect(vi.mocked(vscode.window.showTextDocument).mock.invocationCallOrder[0]).toBeLessThan(
      executeCommand.mock.invocationCallOrder[0] ?? 0,
    )
  })

  test("keeps the TestMyCode sidebar in view when the student works from it", async function () {
    const root = makeTmpDirs({ "src/main.py": "" })
    const executeCommand = vi.spyOn(vscode.commands, "executeCommand").mockResolvedValue(undefined)
    vi.spyOn(sidebarView, "registeredSidebar").mockReturnValue({
      isVisible: true,
    } as sidebarView.SidebarView)
    const context = contextWith(async () => Ok(["src"]), true)

    const shown = await showExerciseSourceFile(context, {
      uri: vscode.Uri.file(root),
      exerciseSlug: "main",
    })

    expect(shown).toBe(true)
    expect(executeCommand).not.toHaveBeenCalled()
  })

  test("retries the reveal while the Explorer has yet to list a folder just added", async function () {
    const root = makeTmpDirs({ "src/main.py": "" })
    let isListed = false
    const executeCommand = vi
      .spyOn(vscode.commands, "executeCommand")
      .mockImplementation(async (command) => {
        if (command === "revealInExplorer" && !isListed) {
          isListed = true
          throw new Error("Tree element not found")
        }
        return undefined
      })
    const context = contextWith(async () => Ok(["src"]), true)

    await showExerciseSourceFile(context, { uri: vscode.Uri.file(root), exerciseSlug: "main" })

    expect(
      executeCommand.mock.calls.filter(([command]) => command === "revealInExplorer"),
    ).toHaveLength(2)
    expect(executeCommand).toHaveBeenLastCalledWith("workbench.action.focusActiveEditorGroup")
  })

  test("reveals a file outside the workspace once its folder joins it", async function () {
    const root = makeTmpDirs({ "src/main.py": "" })
    const executeCommand = vi.spyOn(vscode.commands, "executeCommand").mockResolvedValue(undefined)
    const inWorkspace = vi.spyOn(vscode.workspace, "getWorkspaceFolder").mockReturnValue(undefined)
    let onFoldersChanged: (() => void) | undefined
    vi.spyOn(vscode.workspace, "onDidChangeWorkspaceFolders").mockImplementation((listener) => {
      onFoldersChanged = listener as () => void
      return new vscode.Disposable(() => {})
    })
    const context = contextWith(async () => Ok(["src"]), true)

    await showExerciseSourceFile(context, { uri: vscode.Uri.file(root), exerciseSlug: "main" })
    expect(executeCommand).not.toHaveBeenCalled()

    inWorkspace.mockReturnValue(WORKSPACE_FOLDER)
    onFoldersChanged?.()

    await vi.waitFor(() =>
      expect(executeCommand).toHaveBeenLastCalledWith("workbench.action.focusActiveEditorGroup"),
    )
    expect(executeCommand).toHaveBeenCalledWith(
      "revealInExplorer",
      expect.objectContaining({ fsPath: vscode.Uri.file(path.join(root, "src/main.py")).fsPath }),
    )
  })

  test("leaves the Explorer alone when the setting is off", async function () {
    const root = makeTmpDirs({ "src/main.py": "" })
    const executeCommand = vi.spyOn(vscode.commands, "executeCommand").mockResolvedValue(undefined)
    const context = contextWith(async () => Ok(["src"]), false)

    await showExerciseSourceFile(context, { uri: vscode.Uri.file(root), exerciseSlug: "main" })

    expect(executeCommand).not.toHaveBeenCalled()
  })

  test("leaves the Explorer alone in a window that has just opened the course workspace", async function () {
    const root = makeTmpDirs({ "src/main.py": "" })
    const executeCommand = vi.spyOn(vscode.commands, "executeCommand").mockResolvedValue(undefined)
    const context = contextWith(async () => Ok(["src"]), true)

    await showExerciseSourceFile(
      context,
      { uri: vscode.Uri.file(root), exerciseSlug: "main" },
      false,
    )

    expect(vscode.window.showTextDocument).toHaveBeenCalled()
    expect(executeCommand).not.toHaveBeenCalled()
  })

  test("does not reveal an exercise without a source file", async function () {
    const root = makeTmpDirs({ "notes.txt": "" })
    const executeCommand = vi.spyOn(vscode.commands, "executeCommand").mockResolvedValue(undefined)
    const context = contextWith(async () => Ok(["."]), true)

    await showExerciseSourceFile(context, { uri: vscode.Uri.file(root), exerciseSlug: "notes" })

    expect(executeCommand).not.toHaveBeenCalled()
  })

  test("a failing Explorer command is not the open's failure", async function () {
    const root = makeTmpDirs({ "src/main.py": "" })
    vi.spyOn(vscode.commands, "executeCommand").mockRejectedValue(new Error("no explorer"))
    const context = contextWith(async () => Ok(["src"]), true)

    const shown = await showExerciseSourceFile(context, {
      uri: vscode.Uri.file(root),
      exerciseSlug: "main",
    })

    expect(shown).toBe(false)
  })
})
