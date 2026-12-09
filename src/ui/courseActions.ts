import * as vscode from "vscode"

import type {
  CourseHomeAction,
  CourseHomeExerciseAction,
  CourseIdentifier,
  ExerciseIdentifier,
} from "../../shared/lib"
import {
  assertUnreachable,
  courseHomeActionKey,
  LocalCourseData,
  makeMoocKind,
} from "../../shared/lib"
import * as actions from "../actions"
import type { ReadyActionContext } from "../actions/types"
import type { FailureSink } from "../api/withOperation"
import { reportFailureIn, withOperation } from "../api/withOperation"
import { MOOC_BACKEND_URL, TMC_BACKEND_URL } from "../config/constants"
import { openWebLink } from "../utilities"
import { runAction } from "./actionRegistry"
import { buildCourseHomeView } from "./courseHome"
import { isCourseWorkspaceOpen, openExerciseInCourseWorkspace } from "./courseWorkspace"
import { downloadedNewExercises } from "./downloadedNewExercises"
import { closeCompletedExercises, openCourseExercises } from "./exerciseFolders"
import { showExerciseSourceFile } from "./exerciseSourceFile"
import { lastExerciseReached } from "./lastExerciseReached"
import { recentPolicyChanges } from "./recentPolicyChanges"
import { recentUpdates } from "./recentUpdates"

/** The screen shows each download's progress itself, so the notification is left out. */
const PROGRESS_PLACE = "coursesView"

/**
 * Runs a course action a screen offers on `courseId`.
 *
 * @param shownIn The screen the student asked on, which shows the failure.
 */
export async function runCourseAction(
  actionContext: ReadyActionContext,
  courseId: CourseIdentifier,
  action: CourseHomeAction,
  shownIn: FailureSink,
): Promise<void> {
  const { dialog } = actionContext
  switch (action) {
    case "downloadAllExercises":
    case "downloadNewExercises": {
      const view = buildCourseHomeView(actionContext, courseId)
      if (view.err) {
        return
      }
      // What can still be submitted, a download that failed included.
      const ids =
        action === "downloadNewExercises"
          ? view.val.newExercises.map(({ id }) => id)
          : view.val.parts
              .flatMap((part) => part.exercises)
              .filter(
                (ex) =>
                  ex.status === "missing" || ex.status === "new" || ex.status === "downloadFailed",
              )
              .map(({ id }) => id)
      await withOperation(dialog, { failure: "Could not download the exercises.", shownIn }, () =>
        actions.downloadCourseExercises(actionContext, courseId, ids, PROGRESS_PLACE),
      )
      return
    }
    case "dismissNewExercises":
      await runAction(
        dialog,
        {
          key: courseHomeActionKey(courseId, action),
          label: "Dismissing the new exercises",
          feedback: { kind: "screen", screen: { kind: "courseHome", courseId } },
          whenRunning: "join",
          failure: { failure: "Could not dismiss the new exercises.", shownIn },
        },
        () => {
          downloadedNewExercises.dismiss(courseId)
          return actionContext.startup.userData.clearFromNewExercises(courseId)
        },
      )
      return
    case "updateExercises": {
      const view = buildCourseHomeView(actionContext, courseId)
      if (view.ok) {
        const updates = view.val.updates.map(({ id }) => ({ courseId, exerciseId: id }))
        await withOperation(
          dialog,
          { failure: "Could not update exercises.", shownIn },
          async () => {
            const downloaded = await actions.downloadExerciseUpdates(
              actionContext,
              updates,
              false,
              PROGRESS_PLACE,
            )
            // The updates notice lists the exercises that failed, with why and Try Again.
            return downloaded.map(({ warnings }) => ({
              warnings: warnings.filter((warning) => !warning.failedExercises),
            }))
          },
        )
      }
      return
    }
    case "dismissRecentUpdates":
      recentUpdates.dismiss(courseId)
      return
    case "dismissAiPolicyChange":
      recentPolicyChanges.dismiss(courseId)
      return
    case "dismissLastExerciseReached":
      lastExerciseReached.clear(courseId)
      return
    case "closeCompletedExercises":
      await closeCompletedExercises(actionContext, courseId)
      return
    case "openCourseWorkspace":
      // Opening a workspace may ask first, which is the command layer's to do.
      await vscode.commands.executeCommand("tmc.openCourseWorkspace", courseId)
      return
    case "switchCourseWorkspace":
      await vscode.commands.executeCommand("tmc.switchWorkspace")
      return
    case "revealInCoursesView":
      await vscode.commands.executeCommand("tmc.courseDetails", courseId)
      return
    case "findCourseOnline":
      await openWebLink(courseSearchUrl(actionContext, courseId))
      return
    case "removeCourse":
      // Asks first, which is the command layer's to do.
      await vscode.commands.executeCommand("tmc.removeCourse", courseId)
      return
    case "addSuccessorCourse": {
      const course = actionContext.startup.userData.getCourse(courseId)
      const successorCourseId =
        course.ok && course.val.kind === "mooc" ? course.val.data.successorCourseId : undefined
      if (!successorCourseId) {
        return
      }
      const successorId = makeMoocKind({ moocCourseId: successorCourseId })
      if (actionContext.startup.userData.getCourse(successorId).ok) {
        await vscode.commands.executeCommand("tmc.courseDetails", successorId)
        return
      }
      // A sidebar reloaded meanwhile can ask again; that joins this one.
      const added = await runAction(
        dialog,
        {
          key: courseHomeActionKey(courseId, action),
          label: "Adding the new version of the course",
          feedback: { kind: "screen", screen: { kind: "courseHome", courseId } },
          whenRunning: "join",
          failure: { failure: "Could not add the new version of the course.", shownIn },
        },
        () => actions.addNewCourse(actionContext, "", successorId),
      )
      if (added.ok) {
        await vscode.commands.executeCommand("tmc.courseDetails", successorId)
      }
      return
    }
    default:
      assertUnreachable(action)
  }
}

/**
 * Where the student can look for a course on its backend's site: its material, unless the course
 * is gone and the material with it; then the site's front page.
 */
function courseSearchUrl({ startup }: ReadyActionContext, courseId: CourseIdentifier): string {
  const siteUrl = courseId.kind === "mooc" ? MOOC_BACKEND_URL : TMC_BACKEND_URL
  const course = startup.userData.getCourse(courseId)
  if (course.err || LocalCourseData.getAccessLoss(course.val) === "notFound") {
    return siteUrl
  }
  return LocalCourseData.getMaterialUrl(course.val) ?? siteUrl
}

/**
 * Runs an action a screen offers on one exercise of `courseId`. The caller checks that the
 * exercise belongs to that course.
 *
 * @param shownIn The screen the student asked on, which shows the failure.
 */
export async function runExerciseAction(
  actionContext: ReadyActionContext,
  courseId: CourseIdentifier,
  exerciseId: ExerciseIdentifier,
  action: CourseHomeExerciseAction,
  shownIn: FailureSink,
): Promise<void> {
  const { workspaceManager } = actionContext.startup
  switch (action) {
    case "open": {
      const isOutsideWorkspace = !isCourseWorkspaceOpen(actionContext, courseId)
      // Before the folder joins the workspace, which can keep VS Code busy for seconds.
      const onDisk = workspaceManager.getExercise(exerciseId)
      if (onDisk && !isOutsideWorkspace) {
        await showExerciseSourceFile(actionContext, onDisk)
      }
      await openCourseExercises(actionContext, courseId, [exerciseId], PROGRESS_PLACE, shownIn)
      if (
        isOutsideWorkspace &&
        (await openExerciseInCourseWorkspace(actionContext, courseId, exerciseId))
      ) {
        return
      }
      const downloaded = (!onDisk || isOutsideWorkspace) && workspaceManager.getExercise(exerciseId)
      if (downloaded) {
        await showExerciseSourceFile(actionContext, downloaded)
      }
      return
    }
    case "download":
      await withOperation(
        actionContext.dialog,
        { failure: "Could not download the exercise.", shownIn },
        () =>
          actions.downloadCourseExercises(actionContext, courseId, [exerciseId], PROGRESS_PLACE),
      )
      return
    case "reset":
    case "downloadOldSubmission": {
      const exercise = workspaceManager.getExercise(exerciseId)
      if (!exercise) {
        reportFailureIn(actionContext.dialog, shownIn, "This exercise is not downloaded.")
        return
      }
      // Both confirm first, which is the command layer's to do.
      await vscode.commands.executeCommand(
        action === "reset" ? "tmc.resetExercise" : "tmc.downloadOldSubmission",
        exercise.uri,
      )
      return
    }
    default:
      assertUnreachable(action)
  }
}
