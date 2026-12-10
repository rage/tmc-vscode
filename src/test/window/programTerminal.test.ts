import * as path from "path"

import * as vscode from "vscode"

import {
  commandLine,
  defaultPythonCommand,
  quoteForShell,
  runPythonProgram,
  shellKindOf,
} from "../../window/programTerminal"

suite("shellKindOf", function () {
  test("tells the shells apart by their executable", function () {
    expect(shellKindOf("/bin/bash", "linux")).toBe("posix")
    expect(shellKindOf("/usr/bin/zsh", "darwin")).toBe("posix")
    expect(shellKindOf("/opt/homebrew/bin/fish", "darwin")).toBe("fish")
    expect(shellKindOf("C:\\Program Files\\PowerShell\\7\\pwsh.exe", "win32")).toBe("powershell")
    expect(
      shellKindOf("C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe", "win32"),
    ).toBe("powershell")
    expect(shellKindOf("C:\\Windows\\System32\\cmd.exe", "win32")).toBe("cmd")
    expect(shellKindOf("C:\\Program Files\\Git\\bin\\bash.exe", "win32")).toBe("posix")
  })

  test("takes an unknown shell as Windows' default there and as POSIX elsewhere", function () {
    expect(shellKindOf("", "win32")).toBe("powershell")
    expect(shellKindOf("", "linux")).toBe("posix")
  })
})

suite("quoteForShell", function () {
  test("leaves a plain path bare", function () {
    expect(quoteForShell("src/main.py", "posix")).toBe("src/main.py")
    expect(quoteForShell("src\\main.py", "powershell")).toBe("src\\main.py")
    expect(quoteForShell("src\\main.py", "cmd")).toBe("src\\main.py")
  })

  test("quotes spaces, quotes and other special characters for each shell", function () {
    const file = "src/it's $HOME.py"
    expect(quoteForShell(file, "posix")).toBe(`'src/it'\\''s $HOME.py'`)
    expect(quoteForShell(file, "fish")).toBe(`'src/it\\'s $HOME.py'`)
    expect(quoteForShell("src\\it's me.py", "powershell")).toBe(`'src\\it''s me.py'`)
    expect(quoteForShell("src\\my program.py", "cmd")).toBe(`"src\\my program.py"`)
  })

  test("quotes a backslash for the shells that read it as an escape", function () {
    expect(quoteForShell("src\\main.py", "posix")).toBe(`'src\\main.py'`)
    expect(quoteForShell("src\\main.py", "fish")).toBe(`'src\\\\main.py'`)
  })
})

suite("defaultPythonCommand", function () {
  test("is the Python launcher on Windows and python3 elsewhere", function () {
    expect(defaultPythonCommand("win32")).toEqual(["py", "-3"])
    expect(defaultPythonCommand("linux")).toEqual(["python3"])
    expect(defaultPythonCommand("darwin")).toEqual(["python3"])
  })

  test("makes one line with the file", function () {
    expect(commandLine([...defaultPythonCommand("win32"), "src\\my file.py"], "powershell")).toBe(
      "py -3 'src\\my file.py'",
    )
  })

  test("calls a quoted interpreter in PowerShell, which would print it as a string", function () {
    expect(commandLine(["C:\\Python 3\\python.exe", "main.py"], "powershell")).toBe(
      "& 'C:\\Python 3\\python.exe' main.py",
    )
    expect(commandLine(["/opt/py 3/python", "main.py"], "posix")).toBe("'/opt/py 3/python' main.py")
  })
})

function withPythonExtension(isInstalled: boolean): void {
  vi.mocked(vscode.extensions.getExtension).mockReturnValue(
    (isInstalled ? { id: "ms-python.python", isActive: false } : undefined) as never,
  )
}

suite("runPythonProgram", function () {
  const root = vscode.Uri.file(path.join(path.sep, "exercises", "hello"))
  const file = vscode.Uri.file(path.join(root.fsPath, "src", "hello.py"))
  let terminals: { sendText: ReturnType<typeof vi.fn>; dispose: ReturnType<typeof vi.fn> }[]

  beforeEach(function () {
    terminals = []
    vi.mocked(vscode.window.createTerminal).mockImplementation((() => {
      const terminal = { sendText: vi.fn(), show: vi.fn(), dispose: vi.fn() }
      terminals.push(terminal)
      return terminal
    }) as never)
    vi.spyOn(vscode.commands, "executeCommand").mockResolvedValue(undefined)
    Object.defineProperty(vscode.env, "shell", { value: "/bin/bash", configurable: true })
  })

  afterEach(function () {
    vi.mocked(vscode.extensions.getExtension).mockReset()
    vi.mocked(vscode.window.createTerminal).mockReset()
    vi.restoreAllMocks()
  })

  test("runs the file through the Python extension when it is installed", async function () {
    withPythonExtension(true)

    await runPythonProgram(root, file, "hello")

    expect(vscode.commands.executeCommand).toHaveBeenCalledWith("python.execInTerminal", file)
    expect(vscode.window.createTerminal).not.toHaveBeenCalled()
  })

  test("runs it in a terminal of its own in the exercise root without the extension", async function () {
    withPythonExtension(false)

    await runPythonProgram(root, file, "hello")

    expect(vscode.window.createTerminal).toHaveBeenCalledWith({
      name: "Run hello",
      cwd: root.fsPath,
    })
    expect(terminals[0]?.sendText).toHaveBeenCalledWith(
      commandLine(
        [...defaultPythonCommand(process.platform), path.join("src", "hello.py")],
        "posix",
      ),
    )
  })

  test("runs the interpreter the settings name, when they name one", async function () {
    withPythonExtension(false)
    vi.spyOn(vscode.workspace, "getConfiguration").mockReturnValue({
      get: () => "/opt/py 3/bin/python",
    } as never)

    await runPythonProgram(root, file, "hello")

    expect(terminals[0]?.sendText).toHaveBeenCalledWith(
      commandLine(["/opt/py 3/bin/python", path.join("src", "hello.py")], "posix"),
    )
    expect(terminals[0]?.sendText).toHaveBeenCalledWith(expect.stringMatching(/^'\/opt\/py 3/))
  })

  test("falls back to its own terminal when the extension's command fails", async function () {
    withPythonExtension(true)
    vi.mocked(vscode.commands.executeCommand).mockRejectedValue(new Error("command not found"))

    await runPythonProgram(root, file, "hello")

    expect(terminals).toHaveLength(1)
  })

  test("a new run replaces the exercise's last terminal", async function () {
    withPythonExtension(false)

    await runPythonProgram(root, file, "hello")
    await runPythonProgram(root, file, "hello")

    expect(terminals[0]?.dispose).toHaveBeenCalledOnce()
    expect(terminals[1]?.dispose).not.toHaveBeenCalled()
  })

  test("saves the exercise's unsaved files first, and no others", async function () {
    withPythonExtension(false)
    const save = vi.fn(async () => true)
    const elsewhere = vi.fn(async () => true)
    Object.defineProperty(vscode.workspace, "textDocuments", {
      value: [
        { isDirty: true, uri: file, save },
        {
          isDirty: true,
          uri: vscode.Uri.file(path.join(path.sep, "other", "x.py")),
          save: elsewhere,
        },
      ],
      configurable: true,
    })

    await runPythonProgram(root, file, "hello")

    expect(save).toHaveBeenCalledOnce()
    expect(elsewhere).not.toHaveBeenCalled()
    Object.defineProperty(vscode.workspace, "textDocuments", { value: [], configurable: true })
  })
})
