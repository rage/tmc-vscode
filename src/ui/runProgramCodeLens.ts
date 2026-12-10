import * as vscode from "vscode"

import {
  findExerciseProgramFile,
  isProgramCandidate,
  mainBlockLine,
} from "../actions/findExerciseSourceFile"
import type { ReadyActionContext } from "../actions/types"
import { isPythonExercise } from "../api/languageExtensions"
import { isSamePath } from "../utilities"

/**
 * "Run" above a Python exercise's `if __name__ == "__main__":` block, or on the first line of
 * its program file when that has none; it runs `tmc.runProgram` on the file.
 */
export class RunProgramCodeLensProvider implements vscode.CodeLensProvider {
  public constructor(private readonly _actionContext: ReadyActionContext) {}

  public async provideCodeLenses(document: vscode.TextDocument): Promise<vscode.CodeLens[]> {
    const exercise = this._actionContext.startup.workspaceManager.getExerciseContaining(
      document.uri,
    )
    const file = document.uri.fsPath
    if (
      !exercise ||
      !isPythonExercise(exercise.uri.fsPath) ||
      !isProgramCandidate(exercise.uri.fsPath, file)
    ) {
      return []
    }
    let line = mainBlockLine(document.getText())
    if (line === undefined) {
      const program = await findExerciseProgramFile(this._actionContext, exercise)
      if (program === undefined || !isSamePath(program, file)) {
        return []
      }
      line = 0
    }
    return [
      new vscode.CodeLens(new vscode.Range(line, 0, line, 0), {
        title: "$(play) Run",
        tooltip: "Run this program in a terminal",
        command: "tmc.runProgram",
        arguments: [document.uri],
      }),
    ]
  }
}
