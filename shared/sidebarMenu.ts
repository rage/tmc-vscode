import { z } from "zod"

import type { CourseIdentifier, ExerciseIdentifier } from "./enum"
import { CourseIdentifierSchema, ExerciseIdentifierSchema } from "./enum"

/**
 * What an exercise's context menu can offer, in menu order. Each is a command
 * `tmc.sidebar.exercise.<action>` that package.json lists under `webview/context`, shown by its
 * `tmcCan<Action>` context value.
 */
export const ExerciseMenuActionSchema = z.enum([
  "open",
  "runProgram",
  "runTests",
  "submit",
  "showResults",
  "submissionHistory",
  "submissionSize",
  "exercisePage",
  "modelSolution",
  "getHelp",
  "revealInExplorer",
  "revealInOS",
  "copyLink",
  "download",
  "reset",
])

export type ExerciseMenuAction = z.infer<typeof ExerciseMenuActionSchema>

/** What a part's context menu can offer; commands `tmc.sidebar.part.<action>`. */
export const PartMenuActionSchema = z.enum(["downloadAll", "openPage", "collapseAll", "expandAll"])

export type PartMenuAction = z.infer<typeof PartMenuActionSchema>

/** What decides which of {@link ExerciseMenuAction} apply to an exercise. */
export interface ExerciseMenuFacts {
  isLoggedIn: boolean
  isOnDisk: boolean
  /** Its folder is in this window's workspace, which the Explorer shows. */
  isInWorkspace: boolean
  /** The course no longer lists it. */
  isRemoved: boolean
  isDownloading: boolean
  /** The backend would refuse a submission now. */
  isSubmitRefused: boolean
  isOutOfTries: boolean
  isPassed: boolean
  /** Run Program runs only Python exercises. */
  isPython: boolean
  hasMaterialUrl: boolean
  hasModelSolution: boolean
}

/** The actions that apply to an exercise, in menu order. */
export function exerciseMenuActions(facts: ExerciseMenuFacts): ExerciseMenuAction[] {
  const { isLoggedIn, isOnDisk, isRemoved, isSubmitRefused } = facts
  const canUseBackend = isOnDisk && isLoggedIn && !isRemoved
  const applies: Record<ExerciseMenuAction, boolean> = {
    open: !facts.isDownloading && !isRemoved,
    runProgram: isOnDisk && facts.isPython,
    runTests: isOnDisk,
    submit: canUseBackend && !isSubmitRefused,
    showResults: canUseBackend,
    submissionHistory: canUseBackend,
    submissionSize: isOnDisk,
    exercisePage: facts.hasMaterialUrl,
    modelSolution: isOnDisk && facts.hasModelSolution,
    getHelp: canUseBackend && !isSubmitRefused && !facts.isPassed,
    revealInExplorer: isOnDisk && facts.isInWorkspace,
    revealInOS: isOnDisk,
    copyLink: facts.hasMaterialUrl,
    download: !isOnDisk && isLoggedIn && !isRemoved && !facts.isDownloading,
    reset: canUseBackend && !facts.isOutOfTries,
  }
  return ExerciseMenuActionSchema.options.filter((action) => applies[action])
}

/** The id of the command that runs `action` from the context menu. */
export function exerciseMenuCommand(action: ExerciseMenuAction): string {
  return `tmc.sidebar.exercise.${action}`
}

/** The id of the command that runs `action` from a part's context menu. */
export function partMenuCommand(action: PartMenuAction): string {
  return `tmc.sidebar.part.${action}`
}

/** The context key a `when` clause reads for `action`, e.g. `tmcCanRunTests`. */
export function menuContextKey(action: ExerciseMenuAction | PartMenuAction): string {
  return `tmcCan${action.charAt(0).toUpperCase()}${action.slice(1)}`
}

/** What a context-menu command receives: the element's `data-vscode-context`, plus VS Code's own keys. */
export const ExerciseMenuTargetSchema = z.looseObject({ tmcExercise: ExerciseIdentifierSchema })

export const PartMenuTargetSchema = z.looseObject({
  tmcCourse: CourseIdentifierSchema,
  tmcPart: z.string(),
})

function allowed(actions: readonly (ExerciseMenuAction | PartMenuAction)[]) {
  return Object.fromEntries(actions.map((action) => [menuContextKey(action), true]))
}

/**
 * The `data-vscode-context` of an exercise's row or block, as the JSON the attribute holds. Only
 * the actions that apply are present, as true, so a `when` clause reads a missing one as false.
 */
export function exerciseMenuContext(
  exerciseId: ExerciseIdentifier,
  actions: readonly ExerciseMenuAction[],
): string {
  return JSON.stringify({
    webviewSection: "tmcExercise",
    preventDefaultContextMenuItems: true,
    tmcExercise: exerciseId,
    ...allowed(actions),
  })
}

/** The `data-vscode-context` of a part's heading; see {@link exerciseMenuContext}. */
export function partMenuContext(
  courseId: CourseIdentifier,
  partKey: string,
  actions: readonly PartMenuAction[],
): string {
  return JSON.stringify({
    webviewSection: "tmcPart",
    preventDefaultContextMenuItems: true,
    tmcCourse: courseId,
    tmcPart: partKey,
    ...allowed(actions),
  })
}
