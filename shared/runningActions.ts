import { z } from "zod"

import type { CourseHomeAction, CourseHomeExerciseAction } from "./courseHome"
import { CourseIdentifier, ExerciseIdentifier } from "./enum"
import type { RunnableCommand } from "./protocol"

/** What runs on one exercise's files; any two of these on one exercise conflict. */
export const ExerciseOperationSchema = z.enum([
  "downloading",
  "testing",
  "submitting",
  "pasting",
  "resetting",
  "restoring",
  "cleaning",
])

export type ExerciseOperation = z.infer<typeof ExerciseOperationSchema>

/** What adding an exercise to, or taking it out of, its course workspace is doing. */
export const FolderOperationSchema = z.enum(["opening", "closing"])

export type FolderOperation = z.infer<typeof FolderOperationSchema>

/** The actions the student can start on one course. */
export type CourseVerb =
  | "refresh"
  | "backgroundRefresh"
  | "download"
  | "update"
  | "closeCompleted"
  | "remove"
  | "addSuccessor"
  | "dismiss"

/** Actions that concern the whole extension rather than one course or exercise. */
export type GlobalAction =
  | "startup"
  | "refresh"
  | "backgroundRefresh"
  | "updateCheck"
  | "backgroundUpdateCheck"
  | "login"
  | "logout"
  | "handOver"
  | "openWorkspace"
  | "moveExercisesFolder"
  | "wipe"

/**
 * Names a running action, the same on the host and in a webview: a button is pending while the
 * key it represents runs. Build one with {@link ActionKeys}.
 */
export type ActionKey = string

/** The one way to spell each {@link ActionKey}. */
export const ActionKeys = {
  /** An exercise's files, which one {@link ExerciseOperation} at a time writes or sends. */
  exercise: (id: ExerciseIdentifier): ActionKey => `exercise/${ExerciseIdentifier.key(id)}`,
  /** A Run Tests asked for, from before its test run holds the exercise. */
  testRequest: (id: ExerciseIdentifier): ActionKey =>
    `exercise/${ExerciseIdentifier.key(id)}/testRequest`,
  /** Adding an exercise to its course workspace or taking it out; see {@link FolderOperation}. */
  exerciseFolder: (id: ExerciseIdentifier): ActionKey =>
    `exercise/${ExerciseIdentifier.key(id)}/folder`,
  course: (id: CourseIdentifier, verb: CourseVerb): ActionKey =>
    `course/${CourseIdentifier.key(id)}/${verb}`,
  global: (action: GlobalAction): ActionKey => action,
  /** Installing the VS Code extension `extensionId`. */
  languageExtension: (extensionId: string): ActionKey => `languageExtension/${extensionId}`,
  /** Adding the course an add-course screen listed under `key`. */
  addCourse: (key: string): ActionKey => `addCourse/${key}`,
  /** A request a screen made that no other screen shares, e.g. a submission's feedback. */
  screen: (panelId: number, what: string): ActionKey => `screen/${panelId}/${what}`,
} as const

/**
 * Whether `key` is a refresh's: of every course, asked for or not, or of one course. Two never run
 * at once: they would interleave writes to the stored courses and prompt twice about one exercise.
 */
export function isRefreshKey(key: ActionKey): boolean {
  return (
    key === ActionKeys.global("refresh") ||
    key === ActionKeys.global("backgroundRefresh") ||
    (key.startsWith("course/") && (key.endsWith("/refresh") || key.endsWith("/backgroundRefresh")))
  )
}

/**
 * The keys whose running a screen showing course `courseId` shows as a refresh of it: of the
 * course, of every course, or the exercise update check that ends each.
 */
export function refreshKeysOf(courseId: CourseIdentifier): ActionKey[] {
  return [
    ActionKeys.course(courseId, "refresh"),
    ActionKeys.course(courseId, "backgroundRefresh"),
    ActionKeys.global("refresh"),
    ActionKeys.global("backgroundRefresh"),
    ActionKeys.global("updateCheck"),
    ActionKeys.global("backgroundUpdateCheck"),
  ]
}

/**
 * The key a course home button runs, which it shows as pending while it does: the course's
 * own action, or the one of the command it runs.
 */
export function courseHomeActionKey(
  courseId: CourseIdentifier,
  action: CourseHomeAction,
): ActionKey {
  switch (action) {
    case "downloadAllExercises":
    case "downloadNewExercises":
      return ActionKeys.course(courseId, "download")
    case "updateExercises":
      return ActionKeys.course(courseId, "update")
    case "closeCompletedExercises":
      return ActionKeys.course(courseId, "closeCompleted")
    case "removeCourse":
      return ActionKeys.course(courseId, "remove")
    case "addSuccessorCourse":
      return ActionKeys.course(courseId, "addSuccessor")
    case "openCourseWorkspace":
    case "switchCourseWorkspace":
      return ActionKeys.global("openWorkspace")
    case "dismissNewExercises":
      return ActionKeys.course(courseId, "dismiss")
    case "dismissRecentUpdates":
    case "dismissAiPolicyChange":
    case "dismissLastExerciseReached":
    case "revealInCoursesView":
    case "findCourseOnline":
      return `${ActionKeys.course(courseId, "dismiss")}/${action}`
  }
}

/** The keys a course home exercise row shows as pending, by what each holds the exercise for. */
export function courseHomeExerciseActionKey(
  exerciseId: ExerciseIdentifier,
  action: CourseHomeExerciseAction,
): ActionKey {
  return action === "open" ? ActionKeys.exerciseFolder(exerciseId) : ActionKeys.exercise(exerciseId)
}

/**
 * The key a webview button running `command` shows as pending: the command's own action when it
 * has one; otherwise the button is pending only until the host has started the command.
 */
export function runnableCommandKey(command: RunnableCommand): ActionKey {
  return command === "tmcTreeView.refreshCourses"
    ? ActionKeys.global("refresh")
    : `command/${command}`
}

/** One running action, as a webview shows it. */
export const RunningActionSchema = z.object({
  key: z.string(),
  /** What runs, e.g. "Checking hello-world before submitting"; for a pending button's name. */
  label: z.string(),
  operation: z.union([ExerciseOperationSchema, FolderOperationSchema]).optional(),
  /** How far along it is, 0..1, once it has said. */
  fraction: z.number().optional(),
  /** Whether `cancelAction` stops it. */
  isCancellable: z.boolean(),
})

export type RunningAction = z.infer<typeof RunningActionSchema>

/** An action that ended well since the last snapshot, and what a screen reader hears of it. */
export const FinishedActionSchema = z.object({
  key: z.string(),
  announcement: z.string(),
})

export type FinishedAction = z.infer<typeof FinishedActionSchema>
