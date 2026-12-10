import * as vscode from "vscode"

import { exerciseMaterialUrl, submitRefusalOf } from "../../shared/lib"
import { isPythonExercise } from "../api/languageExtensions"
import type WorkspaceManager from "../api/workspaceManager"
import type { WorkspaceExercise } from "../api/workspaceManager"
import type { UserData } from "../config/userdata"
import { modelSolutionUrl } from "./modelSolution"

/**
 * Keeps the `when`-clause context `key` equal to `compute()`, re-evaluated on each of
 * `events` and written only when it changes.
 */
export function trackContextKey(
  key: string,
  compute: () => boolean,
  events: vscode.Event<unknown>[],
): vscode.Disposable {
  let applied: boolean | undefined
  const update = (): void => {
    const value = compute()
    if (value !== applied) {
      applied = value
      void vscode.commands.executeCommand("setContext", key, value)
    }
  }
  const subscriptions = events.map((event) => event(update))
  update()
  return vscode.Disposable.from(...subscriptions)
}

/**
 * Keeps `test-my-code:ActiveEditorIsExercise` true exactly while the active editor shows a
 * file inside a known exercise, which is what gates the exercise actions on the editor.
 */
export function trackActiveEditorExercise(
  workspaceManager: Pick<WorkspaceManager, "activeExercise" | "onDidChangeExercises">,
): vscode.Disposable {
  return trackContextKey(
    "test-my-code:ActiveEditorIsExercise",
    () => workspaceManager.activeExercise !== undefined,
    [vscode.window.onDidChangeActiveTextEditor, workspaceManager.onDidChangeExercises],
  )
}

/**
 * Keeps `test-my-code:ActiveExerciseIsPython` true exactly while the active editor's exercise is
 * in Python, which is what gates Run Program.
 */
export function trackActiveExerciseIsPython(
  workspaceManager: Pick<WorkspaceManager, "activeExercise" | "onDidChangeExercises">,
): vscode.Disposable {
  return trackContextKey(
    "test-my-code:ActiveExerciseIsPython",
    () => {
      const exercise = workspaceManager.activeExercise
      return exercise !== undefined && isPythonExercise(exercise.uri.fsPath)
    },
    [vscode.window.onDidChangeActiveTextEditor, workspaceManager.onDidChangeExercises],
  )
}

/**
 * Keeps `test-my-code:HasCourses` true exactly while the user has a stored course, which is
 * what completes the walkthrough's "Add Course" step.
 */
export function trackHasCourses(
  userData: Pick<UserData, "getCourses" | "onDidChangeCourses">,
): vscode.Disposable {
  return trackContextKey("test-my-code:HasCourses", () => userData.getCourses().length > 0, [
    userData.onDidChangeCourses,
  ])
}

/**
 * Keeps `test-my-code:HasDownloadedExercises` true exactly while some exercise is on disk,
 * which with an open course workspace completes the walkthrough's download step.
 */
export function trackHasDownloadedExercises(
  workspaceManager: Pick<WorkspaceManager, "getExercises" | "onDidChangeExercises">,
): vscode.Disposable {
  return trackContextKey(
    "test-my-code:HasDownloadedExercises",
    () => workspaceManager.getExercises().length > 0,
    [workspaceManager.onDidChangeExercises],
  )
}

/**
 * Keeps `test-my-code:ActiveExerciseRemoved` true exactly while the active editor's exercise is
 * on disk but not among its course's exercises: removed, or hidden until its chapter opens. That
 * hides the actions that need the backend.
 */
export function trackActiveExerciseRemoved(
  workspaceManager: Pick<WorkspaceManager, "activeExercise" | "onDidChangeExercises">,
  userData: Pick<UserData, "getCourse" | "getExercise" | "onDidChangeCourses">,
): vscode.Disposable {
  return trackContextKey(
    "test-my-code:ActiveExerciseRemoved",
    () => {
      const exercise = workspaceManager.activeExercise
      return (
        exercise !== undefined &&
        userData.getExercise(exercise.id).err &&
        userData.getCourse(exercise.courseId).ok
      )
    },
    [
      vscode.window.onDidChangeActiveTextEditor,
      workspaceManager.onDidChangeExercises,
      userData.onDidChangeCourses,
    ],
  )
}

/**
 * Keeps `test-my-code:ActiveExerciseSubmitRefused` true exactly while the backend would refuse a
 * submission of the active editor's exercise (see `submitRefusalOf`), which hides Submit. Judged
 * when the editor, the exercises or the courses change, so a deadline passing in between shows
 * only then; the submit action checks again.
 */
export function trackActiveExerciseSubmitRefused(
  workspaceManager: Pick<WorkspaceManager, "activeExercise" | "onDidChangeExercises">,
  userData: Pick<UserData, "getExercise" | "onDidChangeCourses">,
): vscode.Disposable {
  return trackContextKey(
    "test-my-code:ActiveExerciseSubmitRefused",
    () => {
      const exercise = workspaceManager.activeExercise
      const stored = exercise && userData.getExercise(exercise.id)
      return (
        stored?.ok === true &&
        submitRefusalOf(stored.val.exercise, new Date(), stored.val.course) !== undefined
      )
    },
    [
      vscode.window.onDidChangeActiveTextEditor,
      workspaceManager.onDidChangeExercises,
      userData.onDidChangeCourses,
    ],
  )
}

/** The context keys {@link trackExerciseFolders} sets, each a list of exercise folder paths. */
export interface ExerciseFolderLists {
  "test-my-code:ExerciseFolders": string[]
  "test-my-code:PythonExerciseFolders": string[]
  "test-my-code:RemovedExerciseFolders": string[]
  "test-my-code:SubmitRefusedExerciseFolders": string[]
  "test-my-code:NoModelSolutionExerciseFolders": string[]
  "test-my-code:NoExercisePageExerciseFolders": string[]
}

/** Sorts the exercises' folders into the lists the Explorer menu's `when` clauses read. */
export function exerciseFolderLists(
  exercises: readonly Pick<WorkspaceExercise, "id" | "courseId" | "uri">[],
  userData: Pick<UserData, "getCourse" | "getExercise">,
  now: Date,
): ExerciseFolderLists {
  const lists: ExerciseFolderLists = {
    "test-my-code:ExerciseFolders": [],
    "test-my-code:PythonExerciseFolders": [],
    "test-my-code:RemovedExerciseFolders": [],
    "test-my-code:SubmitRefusedExerciseFolders": [],
    "test-my-code:NoModelSolutionExerciseFolders": [],
    "test-my-code:NoExercisePageExerciseFolders": [],
  }
  for (const { id, courseId, uri } of exercises) {
    const folder = explorerPathOf(uri)
    lists["test-my-code:ExerciseFolders"].push(folder)
    if (isPythonExercise(folder)) {
      lists["test-my-code:PythonExerciseFolders"].push(folder)
    }
    const stored = userData.getExercise(id)
    if (stored.err) {
      if (userData.getCourse(courseId).ok) {
        lists["test-my-code:RemovedExerciseFolders"].push(folder)
      }
      continue
    }
    const { exercise, course } = stored.val
    if (submitRefusalOf(exercise, now, course) !== undefined) {
      lists["test-my-code:SubmitRefusedExerciseFolders"].push(folder)
    }
    if (modelSolutionUrl(stored.val) === undefined) {
      lists["test-my-code:NoModelSolutionExerciseFolders"].push(folder)
    }
    if (exercise.kind !== "mooc" || exerciseMaterialUrl(exercise.data) === undefined) {
      lists["test-my-code:NoExercisePageExerciseFolders"].push(folder)
    }
  }
  return lists
}

/**
 * The path the Explorer gives `folder` as `resourcePath`: its workspace folder's own spelling,
 * whose case can differ on Windows, where a `when` clause's `in` still compares exactly.
 */
function explorerPathOf(folder: vscode.Uri): string {
  const root = vscode.workspace.getWorkspaceFolder(folder)?.uri.fsPath
  // Equal up to case means it is the workspace folder itself.
  return root?.toLowerCase() === folder.fsPath.toLowerCase() ? root : folder.fsPath
}

/**
 * Keeps the {@link ExerciseFolderLists} keys equal to the exercises' folders. Explorer menu
 * entries test `resourcePath in <key>`, which matches only the exercise folder itself, never the
 * files inside it: a negative list still shows the entry on files, a positive one needs a file
 * test.
 */
export function trackExerciseFolders(
  workspaceManager: Pick<WorkspaceManager, "getExercises" | "onDidChangeExercises">,
  userData: Pick<UserData, "getCourse" | "getExercise" | "onDidChangeCourses">,
): vscode.Disposable {
  let applied: string | undefined
  const update = (): void => {
    const lists = exerciseFolderLists(workspaceManager.getExercises(), userData, new Date())
    const serialized = JSON.stringify(lists)
    if (serialized === applied) {
      return
    }
    applied = serialized
    for (const [key, folders] of Object.entries(lists)) {
      void vscode.commands.executeCommand("setContext", key, folders)
    }
  }
  // A bulk download fires an event per exercise; each update walks every exercise.
  let pendingUpdate: ReturnType<typeof setTimeout> | undefined
  const scheduleUpdate = (): void => {
    pendingUpdate ??= setTimeout(() => {
      pendingUpdate = undefined
      update()
    }, FOLDER_LISTS_UPDATE_DELAY_MS)
  }
  const subscriptions = [workspaceManager.onDidChangeExercises, userData.onDidChangeCourses].map(
    (event) => event(scheduleUpdate),
  )
  update()
  return vscode.Disposable.from(...subscriptions, {
    dispose: () => clearTimeout(pendingUpdate),
  })
}

const FOLDER_LISTS_UPDATE_DELAY_MS = 50
