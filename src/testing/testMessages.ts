import * as path from "path"

import * as vscode from "vscode"

import type { TestResult } from "../../shared/langsSchema"
import type { SourceFileFinder } from "./sourceFiles"
import type { StackFrame } from "./stackTrace"
import { parseStackTrace } from "./stackTrace"

// JUnit 4's `expected:<3> but was:<4>` and JUnit 5's `expected: <3> but was: <4>`.
const JUNIT_COMPARISON = /expected: ?<(?<expected>[\s\S]*)> but was: ?<(?<actual>[\s\S]*)>/

/**
 * The message a failed test is reported with: a diff when the assertion names what it
 * expected, located at the innermost stack frame inside the exercise.
 */
export async function failureMessage(
  result: TestResult,
  exercisePath: string,
  findFile?: SourceFileFinder,
): Promise<vscode.TestMessage> {
  const { frames, details } = await parseStackTrace(result.exception, exercisePath, findFile)
  const text = result.message || details.join("\n") || "The test failed."
  const comparison = JUNIT_COMPARISON.exec(text)?.groups
  const message =
    comparison?.expected !== undefined && comparison.actual !== undefined
      ? vscode.TestMessage.diff(text, comparison.expected, comparison.actual)
      : new vscode.TestMessage(text)

  message.stackTrace = frames.map(
    ({ label, file, line }) =>
      new vscode.TestMessageStackFrame(
        label,
        file === undefined ? undefined : vscode.Uri.file(file),
        line === undefined ? undefined : new vscode.Position(line - 1, 0),
      ),
  )
  const located = frames.find((frame) => isInExercise(frame, exercisePath))
  if (located?.file !== undefined && located.line !== undefined) {
    message.location = new vscode.Location(
      vscode.Uri.file(located.file),
      new vscode.Position(located.line - 1, 0),
    )
  }
  return message
}

// Python exercises ship their test helpers in `tmc/`; a failure inside one belongs to the
// test that called it.
function isInExercise(frame: StackFrame, exercisePath: string): boolean {
  if (frame.file === undefined) {
    return false
  }
  const relative = path.relative(exercisePath, frame.file)
  return (
    relative !== "" &&
    !relative.startsWith("..") &&
    !path.isAbsolute(relative) &&
    relative.split(path.sep)[0] !== "tmc"
  )
}

// The CLI reports each error of a chain as a line, outermost first.
const TRACE_LINE = /^Caused by: (?<cause>.+)$/

/** CLI causes reworded for a student, where the CLI's own words name its internals. */
const CAUSE_WORDINGS: [RegExp, string][] = [
  [
    /^No matching plugin found for /,
    "This exercise is missing files TestMyCode needs. Reset Exercise brings them back.",
  ],
]

/**
 * The text a local test run that failed before running any test is reported with: a headline,
 * a known cause in the student's words, the next step, then the CLI's own words under Details.
 *
 * @param suggestsReset Whether the failure can come from the exercise's own files, which a
 *   reset restores; an environment failure such as a missing Python cannot. A JDK that does not
 *   start is recognised here and gets its own remedy instead.
 */
export function runFailureText(error: Error, details: string, suggestsReset: boolean): string {
  if (isBrokenJava(`${error.message}\n${details}`)) {
    // The CLI's own words then only say that it stopped; the JVM's lines in `details` say why.
    return [`${BROKEN_JAVA_HEADLINE}\n${BROKEN_JAVA_REMEDY}`, details].filter(Boolean).join("\n\n")
  }
  const causes = details
    .split("\n\n", 1)[0]
    ?.split("\n")
    .flatMap((line) => TRACE_LINE.exec(line)?.groups?.cause ?? [])
  const deepest = causes?.at(-1)
  const known = deepest === undefined ? undefined : reworded(deepest)
  const lines = ["The tests could not be run.", ...(known === undefined ? [] : [known])]
  if (suggestsReset && known === undefined) {
    lines.push("If the exercise's files are damaged, Reset Exercise restores its template.")
  }
  const raw = details.includes(error.message) ? details : [error.message, details]
  return [lines.join("\n"), `Details:\n${[raw].flat().filter(Boolean).join("\n\n")}`].join("\n\n")
}

function reworded(cause: string): string | undefined {
  return CAUSE_WORDINGS.find(([pattern]) => pattern.test(cause))?.[1]
}

// The CLI's own words for a JDK that cannot start, and what a JVM prints when it fails to.
const BROKEN_JAVA =
  /Java at .+ does not start|Error occurred during initialization of VM|Unable to load (?:zip|native) library/

/** How a local test run that a JDK not starting stopped is headed. */
export const BROKEN_JAVA_HEADLINE = "The tests could not be run: Java did not start."

/** What fixes a JDK that does not start, as the extension configures it. */
export const BROKEN_JAVA_REMEDY = "Choose a working Java in the Java Home setting."

/** Whether a failed run's message or details say the JDK it ran with does not start. */
export function isBrokenJava(text: string): boolean {
  return BROKEN_JAVA.test(text)
}

/**
 * What a run langs stopped for taking too long is reported with.
 *
 * @param timedOutAfterMs The limit the tests ran into.
 */
export function timeoutText(timedOutAfterMs: number): string {
  const seconds = Math.round(timedOutAfterMs / 1000)
  return (
    `The tests took too long (${seconds} seconds) and were stopped. Check your code for an ` +
    "endless loop."
  )
}
