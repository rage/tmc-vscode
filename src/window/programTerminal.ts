import * as path from "path"

import * as vscode from "vscode"

import { PYTHON_EXTENSION_ID } from "../api/languageExtensions"
import { Logger } from "../utilities"
import { resolvePythonInterpreter } from "./index"

/** How a shell reads quotes, which decides how a command line for it is written. */
export type ShellKind = "posix" | "fish" | "powershell" | "cmd"

/** The kind of the shell at `shellPath`; on Windows an unknown shell is taken as PowerShell. */
export function shellKindOf(shellPath: string, platform: NodeJS.Platform): ShellKind {
  const name = path.win32
    .basename(shellPath)
    .toLowerCase()
    .replace(/\.exe$/, "")
  if (name === "pwsh" || name === "powershell") {
    return "powershell"
  }
  if (name === "cmd") {
    return "cmd"
  }
  if (name === "fish") {
    return "fish"
  }
  return platform === "win32" && name === "" ? "powershell" : "posix"
}

/** `argument` as one word for a `kind` shell, left bare when nothing in it is special. */
export function quoteForShell(argument: string, kind: ShellKind): string {
  const isPlain = kind === "posix" || kind === "fish" ? /^[\w./:+-]+$/ : /^[\w./\\:+-]+$/
  if (isPlain.test(argument)) {
    return argument
  }
  switch (kind) {
    case "posix":
      return `'${argument.replaceAll("'", `'\\''`)}'`
    case "fish":
      return `'${argument.replaceAll("\\", "\\\\").replaceAll("'", "\\'")}'`
    case "powershell":
      return `'${argument.replaceAll("'", "''")}'`
    case "cmd":
      // Windows file names cannot hold a double quote.
      return `"${argument}"`
  }
}

/** The command that starts Python 3 where no interpreter is known: `py -3` on Windows. */
export function defaultPythonCommand(platform: NodeJS.Platform): string[] {
  return platform === "win32" ? ["py", "-3"] : ["python3"]
}

/** The line a `kind` shell runs `command` with. */
export function commandLine(command: readonly string[], kind: ShellKind): string {
  const line = command.map((word) => quoteForShell(word, kind)).join(" ")
  // PowerShell reads a quoted first word as a string, not as a command to run.
  return kind === "powershell" && line.startsWith("'") ? `& ${line}` : line
}

// By exercise folder: a new run replaces the last one instead of typing into its program.
const programTerminals = new Map<string, vscode.Terminal>()

/**
 * Runs the Python program `file` of the exercise at `exerciseRoot` in a terminal, after saving
 * the exercise's unsaved files: through the Python extension when it is installed, which uses
 * the interpreter the student picked, else in a terminal of our own in the exercise root, with
 * `python.defaultInterpreterPath` when set and `python3` (`py -3` on Windows) when not.
 *
 * @param name The exercise as the terminal's title names it.
 */
export async function runPythonProgram(
  exerciseRoot: vscode.Uri,
  file: vscode.Uri,
  name: string,
): Promise<void> {
  await saveFilesUnder(exerciseRoot)
  if (vscode.extensions.getExtension(PYTHON_EXTENSION_ID)) {
    try {
      await vscode.commands.executeCommand("python.execInTerminal", file)
      return
    } catch (e) {
      // An internal command of the Python extension, so it may be gone in a later version.
      Logger.warn("The Python extension could not run the program; running it directly", e)
    }
  }
  const root = exerciseRoot.fsPath
  programTerminals.get(root)?.dispose()
  const terminal = vscode.window.createTerminal({ name: `Run ${name}`, cwd: root })
  programTerminals.set(root, terminal)
  const kind = shellKindOf(vscode.env.shell, process.platform)
  const interpreter = resolvePythonInterpreter(exerciseRoot)
  const command = [
    ...(interpreter ? [interpreter] : defaultPythonCommand(process.platform)),
    path.relative(root, file.fsPath),
  ]
  terminal.show()
  terminal.sendText(commandLine(command, kind))
}

async function saveFilesUnder(folder: vscode.Uri): Promise<void> {
  const prefix = folder.fsPath + path.sep
  await Promise.all(
    vscode.workspace.textDocuments
      .filter((document) => document.isDirty && document.uri.fsPath.startsWith(prefix))
      .map((document) => document.save()),
  )
}
