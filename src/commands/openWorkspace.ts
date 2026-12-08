import type { Result } from "ts-results"
import { Ok } from "ts-results"
import * as vscode from "vscode"

import type { ExerciseIdentifier } from "../../shared/lib"
import { ActionKeys, LocalCourseData } from "../../shared/lib"
import { openExercises } from "../actions"
import { isDownloadKey } from "../actions/downloadOrUpdateExercises"
import type { ReadyActionContext } from "../actions/types"
import { isAiAllowed } from "../api/aiRestriction"
import type { ActionRun } from "../ui/actionRegistry"
import { actionRegistry, runAction } from "../ui/actionRegistry"
import { showExerciseSourceFile } from "../ui/exerciseSourceFile"
import { countOf, isSamePath, Logger } from "../utilities"
import { isWalkthroughOpen } from "../window/walkthrough"
import { withholdCourseWorkspaceOffer } from "./offerCourseWorkspace"

/**
 * Opens a course's workspace in this window.
 *
 * Asks first only when that closes something of the student's own, a folder or a workspace
 * that is not a course workspace, and then offers a new window instead. Another course's
 * workspace has nothing to lose: course workspaces save on focus change.
 *
 * Resolves once the open was handed to VS Code, which then reloads the window, or once it was
 * declined, cancelled or failed; a failure has been reported by then. A call made while an open
 * is in progress, for any course, joins that open instead of starting another.
 *
 * @param exerciseToOpen An exercise on disk for the opened window to open and show.
 * @returns Whether the open was handed to VS Code.
 */
export async function openWorkspace(
  actionContext: ReadyActionContext,
  course: LocalCourseData,
  exerciseToOpen?: ExerciseIdentifier,
): Promise<boolean> {
  const title = LocalCourseData.getCourseTitle(course)
  const opened = await runAction(
    actionContext.dialog,
    {
      key: ActionKeys.global("openWorkspace"),
      label: `Opening the ${title} course workspace`,
      feedback: { kind: "notification" },
      whenRunning: "join",
      isCancellable: true,
      failure: { failure: "Failed to open the course workspace." },
    },
    (run) => openIn(actionContext, course, run, exerciseToOpen),
  )
  return opened.ok && opened.val
}

async function openIn(
  actionContext: ReadyActionContext,
  course: LocalCourseData,
  run: ActionRun,
  exerciseToOpen: ExerciseIdentifier | undefined,
): Promise<Result<boolean, Error>> {
  const { dialog } = actionContext
  const { courseWorkspaceSwitches, resources, workspaceManager } = actionContext.startup

  const courseSlug = LocalCourseData.getCourseName(course)
  const title = LocalCourseData.getCourseTitle(course)
  withholdCourseWorkspaceOffer({ backend: course.kind, courseSlug })
  const currentWorkspaceFile = vscode.workspace.workspaceFile
  const workspaceFile = resources.getWorkspaceFilePath(courseSlug, course.kind)
  const workspaceAsUri = vscode.Uri.file(workspaceFile)
  Logger.info(`Current workspace: ${currentWorkspaceFile?.fsPath}`)
  Logger.info(`Course workspace: ${workspaceFile}`)

  // `vscode.openFolder` reloads the window even for the workspace already open,
  // discarding unsaved editors, so only focus the explorer in that case.
  if (currentWorkspaceFile && isSamePath(currentWorkspaceFile.fsPath, workspaceAsUri.fsPath)) {
    Logger.info("Workspace already open, changing focus to this workspace.")
    await vscode.commands.executeCommand("workbench.files.action.focusFilesExplorer")
    return Ok(false)
  }

  const isEmptyWindow =
    !currentWorkspaceFile && (vscode.workspace.workspaceFolders ?? []).length === 0
  const where =
    isEmptyWindow || workspaceManager.activeCourse !== undefined
      ? "here"
      : await run.ask(
          dialog.choose(
            `Open the ${title} course workspace?`,
            { detail: `${vscode.workspace.name ?? "The open folder"} will close in this window.` },
            ["Open Here", "here" as const],
            ["Open in New Window", "newWindow" as const],
          ),
        )
  if (where === undefined) {
    return Ok(false)
  }
  // A workspace file written mid-download misses the new exercises, and adding them once the
  // workspace is open restarts its extension host; a reload would also kill the download.
  const isDownloaded = await actionRegistry.waitUntilIdle(
    run,
    isDownloadKey,
    (downloads) =>
      `Opening the ${title} course workspace once ${
        downloads.length === 1
          ? "a download finishes"
          : `${countOf(downloads.length, "download")} finish`
      }`,
  )
  if (!isDownloaded) {
    Logger.info("Opening the course workspace cancelled while downloads ran")
    return Ok(false)
  }
  return prepareAndOpen()

  async function prepareAndOpen(): Promise<Result<boolean, Error>> {
    const aiOffSettingsWritten = await workspaceManager.prepareWorkspaceFileToOpen(
      courseSlug,
      course.kind,
      !isAiAllowed(course),
    )
    // A new window leaves the walkthrough open in this one.
    await courseWorkspaceSwitches.record(workspaceAsUri.fsPath, {
      isWalkthroughOpen: where === "here" && isWalkthroughOpen(),
      aiOffSettingsWritten,
      exerciseToOpen,
    })
    await vscode.commands.executeCommand("vscode.openFolder", workspaceAsUri, {
      forceNewWindow: where === "newWindow",
    })
    return Ok(true)
  }
}

/**
 * Opens and shows the exercise whose click switched the previous window to this course
 * workspace; see {@link openExerciseInCourseWorkspace}. Failures are reported by `openExercises`'s
 * own warnings and logged here.
 */
export async function openExerciseOpenedBySwitch(
  actionContext: ReadyActionContext,
  exerciseId: ExerciseIdentifier,
): Promise<void> {
  const { workspaceManager } = actionContext.startup
  const exercise = workspaceManager.getExercise(exerciseId)
  if (!exercise) {
    Logger.warn("The exercise to open after the workspace switch is not on disk")
    return
  }
  const opened = await openExercises(actionContext, [exerciseId], exercise.courseId)
  if (opened.err) {
    Logger.warn("Failed to open the exercise after the workspace switch", opened.val)
    return
  }
  await showExerciseSourceFile(actionContext, exercise)
}
