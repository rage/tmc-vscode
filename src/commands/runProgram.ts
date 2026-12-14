import { promises as fs } from "fs"

import { Err, Ok } from "ts-results"
import * as vscode from "vscode"

import { ActionKeys } from "../../shared/lib"
import {
  findExerciseProgramFile,
  isProgramCandidate,
  mainBlockLine,
} from "../actions/findExerciseSourceFile"
import type { ReadyActionContext } from "../actions/types"
import { isPythonExercise } from "../api/languageExtensions"
import type { WorkspaceExercise } from "../api/workspaceManager"
import { displayNameOf } from "../api/workspaceManager"
import { runPythonProgram } from "../window/programTerminal"
import { runForExercise } from "./runForExercise"

/**
 * Runs a Python exercise's program in a terminal, where the student can type its input.
 *
 * @param resource The file to run when it is a program file with a main block, as the CodeLens
 * passes it; otherwise any file or folder of the exercise, whose program file then runs. The
 * active editor's exercise when omitted.
 */
export async function runProgram(
  actionContext: ReadyActionContext,
  resource: vscode.Uri | undefined,
): Promise<void> {
  await runForExercise(
    actionContext,
    resource,
    "Running the program",
    async (exercise) => {
      if (!isPythonExercise(exercise.uri.fsPath)) {
        return Err(new Error(`Run Program runs only Python exercises.`))
      }
      const file = await programFileOf(actionContext, exercise, resource)
      if (!file) {
        return Err(new Error(`${displayNameOf(exercise)} has no Python file to run.`))
      }
      await runPythonProgram(exercise.uri, vscode.Uri.file(file), exercise.exerciseSlug)
      return Ok.EMPTY
    },
    {
      trustedCommand: "tmc.runProgram",
      needsCourseWorkspace: true,
      action: (exercise) => ({
        key: ActionKeys.runProgram(exercise.id),
        label: `Running ${displayNameOf(exercise)}`,
        feedback: { kind: "statusBar" },
        whenRunning: "join",
      }),
    },
  )
}

async function programFileOf(
  actionContext: ReadyActionContext,
  exercise: WorkspaceExercise,
  resource: vscode.Uri | undefined,
): Promise<string | undefined> {
  const asked = resource?.fsPath
  if (asked && isProgramCandidate(exercise.uri.fsPath, asked)) {
    const source = await fs.readFile(asked, "utf8").catch(() => "")
    if (mainBlockLine(source) !== undefined) {
      return asked
    }
  }
  return findExerciseProgramFile(actionContext, exercise)
}
