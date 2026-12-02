import type { Result } from "ts-results"
import { Err } from "ts-results"
import * as vscode from "vscode"

import type {
  CourseDetailsPanel,
  CourseHomeAction,
  CourseHomeExerciseAction,
  CourseHomeView,
  ExerciseIdentifier,
} from "../../../shared/lib"
import {
  ActionKeys,
  assertUnreachable,
  courseHomeActionKey,
  CourseIdentifier,
  isRefreshKey,
  LocalCourseData,
  makeMoocKind,
} from "../../../shared/lib"
import * as actions from "../../actions"
import type { ReadyActionContext } from "../../actions/types"
import { languageExtensionById } from "../../api/languageExtensions"
import type { FailureSink } from "../../api/withOperation"
import { reportFailureIn, withOperation } from "../../api/withOperation"
import { MOOC_BACKEND_URL, TMC_BACKEND_URL } from "../../config/constants"
import { isSessionLost } from "../../errors"
import { runAction } from "../../ui/actionRegistry"
import { buildCourseHomeView } from "../../ui/courseHome"
import { showExerciseSourceFile } from "../../ui/exerciseSourceFile"
import { installWithFeedback } from "../../ui/languageExtensionOffer"
import { lastExerciseReached } from "../../ui/lastExerciseReached"
import { recentPolicyChanges } from "../../ui/recentPolicyChanges"
import { recentUpdates } from "../../ui/recentUpdates"
import { closeCompletedExercises, openCourseExercises } from "../../ui/treeview/treeCommands"
import { Logger, openWebLink } from "../../utilities"
import type { HandlerMap, PanelHost } from "../router"
import { screenFailureSink } from "../screenFailures"

/** The course home does each download's progress itself, so the notification is left out. */
const PROGRESS_PLACE = "coursesView"

/** The CourseDetails screen's messages. */
export const courseDetailsHandlers = {
  requestCourseDetailsData: {
    requiresReady: true,
    handle(message, { actionContext }): Result<CourseHomeView, Error> {
      const view = buildCourseHomeView(actionContext, message.sourcePanel.courseId)
      if (view.err) {
        Logger.error("Failed to read the course.", view.val)
      }
      return view
    },
  },
  refreshCourseDetails: {
    requiresReady: true,
    async handle(message, { host, actionContext }): Promise<Result<CourseHomeView, Error>> {
      const route = shownCourseDetails(host, message.sourcePanel.id)
      if (!route) {
        return Err(new Error("This panel no longer shows a course."))
      }
      const { courseId } = route
      const course = actionContext.startup.userData.getCourse(courseId)
      // One refresh of a course at a time, of every course included: a click meanwhile waits.
      const updateResult = await runAction(
        actionContext.dialog,
        {
          key: ActionKeys.course(courseId, "refresh"),
          label: `Refreshing ${course.ok ? LocalCourseData.getCourseTitle(course.val) : "the course"}`,
          feedback: { kind: "screen", screen: { kind: "courseHome", courseId } },
          whenRunning: "join",
          conflictsWith: isRefreshKey,
          doneLabel: "Course refreshed",
          // Silent: the panel that asked shows the failure, remedies included.
          failure: { failure: "Failed to update course.", silent: true },
        },
        async () => {
          const updated = await actions.updateCourse(actionContext, courseId)
          // `updateCourse` does not rescan, and a course update can drop exercises still on disk.
          const rescanResult = await actions.refreshLocalExercises(actionContext)
          if (rescanResult.err) {
            Logger.warn("Failed to rescan the local exercises", rescanResult.val)
          }
          return updated
        },
      )
      // The panel that asked is on screen, so its notice is the whole announcement.
      if (updateResult.ok && updateResult.val.aiPolicyChange) {
        recentPolicyChanges.addChangeOf(updateResult.val.aiPolicyChange.course)
      }
      // A teacher's change to a downloaded exercise shows as an update only once checked for.
      // Not awaited: the course home shows the check as a refresh while it runs, and its failure.
      if (updateResult.ok && updateResult.val.isUpdated) {
        vscode.commands
          .executeCommand("tmc.updateExercises", "silent", true, courseId)
          .then(undefined, (e) =>
            Logger.error("Checking for exercise updates after a refresh failed", e),
          )
      }
      if (updateResult.err) {
        actionContext.dialog.noteSessionLost(updateResult.val)
      }
      // Logged out or expired, the view's own notice says so; an error box would only repeat it.
      const { authState } = actionContext
      const isNoticed = !authState.loggedIn || authState.isSessionExpired
      if (updateResult.err && !(isSessionLost(updateResult.val) && isNoticed)) {
        return updateResult
      }
      return buildCourseHomeView(actionContext, courseId)
    },
  },
  courseAction: {
    requiresReady: true,
    async handle(message, { host, actionContext }): Promise<void> {
      const route = shownCourseDetails(host, message.sourcePanel.id)
      if (!route) {
        Logger.warn("Ignoring a course action from a panel that no longer shows a course")
        return
      }
      const shownIn = screenFailureSink(host, route)
      await runCourseAction(actionContext, route.courseId, message.action, shownIn)
    },
  },
  courseExerciseAction: {
    requiresReady: true,
    async handle(message, { host, actionContext }): Promise<void> {
      const route = shownCourseDetails(host, message.sourcePanel.id)
      if (!route) {
        Logger.warn("Ignoring an exercise action from a panel that no longer shows a course")
        return
      }
      // The id comes from the webview, so it may only name an exercise of the course shown.
      const stored = actionContext.startup.userData.getExercise(message.exerciseId)
      if (
        stored.err ||
        !CourseIdentifier.equals(LocalCourseData.getCourseId(stored.val.course), route.courseId)
      ) {
        Logger.warn("Ignoring an exercise action for an exercise of another course")
        return
      }
      if (message.action === "open") {
        lastExerciseReached.clear(route.courseId)
      }
      const shownIn = screenFailureSink(host, route)
      await runExerciseAction(
        actionContext,
        route.courseId,
        message.exerciseId,
        message.action,
        shownIn,
      )
    },
  },
  installLanguageExtension: {
    requiresReady: true,
    async handle(message, { host, actionContext }): Promise<void> {
      // The id comes from the webview, so it may only name an extension the course home offers.
      const extension = languageExtensionById(message.extensionId)
      const route = shownCourseDetails(host, message.sourcePanel.id)
      if (!extension || !route) {
        Logger.warn("Ignoring an install of an extension the course home does not offer")
        return
      }
      await installWithFeedback(
        actionContext.dialog,
        extension,
        { kind: "screen", screen: { kind: "courseHome", courseId: route.courseId } },
        screenFailureSink(host, route),
      )
    },
  },
} satisfies Partial<HandlerMap>

async function runCourseAction(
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
      // As the Download All command does: only what can still be submitted.
      const ids =
        action === "downloadNewExercises"
          ? view.val.newExercises.map(({ id }) => id)
          : view.val.parts
              .flatMap((part) => part.exercises)
              .filter((ex) => ex.status === "missing" || ex.status === "new")
              .map(({ id }) => id)
      await withOperation(dialog, { failure: "Failed to download the exercises.", shownIn }, () =>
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
          failure: { failure: "Failed to dismiss the new exercises.", shownIn },
        },
        () => actionContext.startup.userData.clearFromNewExercises(courseId),
      )
      return
    case "updateExercises": {
      const view = buildCourseHomeView(actionContext, courseId)
      if (view.ok) {
        const updates = view.val.updates.map(({ id }) => ({ courseId, exerciseId: id }))
        await withOperation(
          dialog,
          { failure: "Failed to update exercises.", shownIn },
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
      await actionContext.coursesTree.revealCourse(courseId)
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
      // A course home reloaded meanwhile can ask again; that joins this one.
      const added = await runAction(
        dialog,
        {
          key: courseHomeActionKey(courseId, action),
          label: "Adding the new version of the course",
          feedback: { kind: "screen", screen: { kind: "courseHome", courseId } },
          whenRunning: "join",
          failure: { failure: "Failed to add the new version of the course.", shownIn },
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

async function runExerciseAction(
  actionContext: ReadyActionContext,
  courseId: CourseIdentifier,
  exerciseId: ExerciseIdentifier,
  action: CourseHomeExerciseAction,
  shownIn: FailureSink,
): Promise<void> {
  const { workspaceManager } = actionContext.startup
  switch (action) {
    case "open": {
      // Before the folder joins the workspace, which can keep VS Code busy for seconds.
      const onDisk = workspaceManager.getExercise(exerciseId)
      if (onDisk) {
        await showExerciseSourceFile(actionContext, onDisk)
      }
      await openCourseExercises(actionContext, courseId, [exerciseId], PROGRESS_PLACE, shownIn)
      const downloaded = !onDisk && workspaceManager.getExercise(exerciseId)
      if (downloaded) {
        await showExerciseSourceFile(actionContext, downloaded)
      }
      return
    }
    case "download":
      await withOperation(
        actionContext.dialog,
        { failure: "Failed to download the exercise.", shownIn },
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

/** The course home `host` shows, if it is still panel `id`. */
function shownCourseDetails(host: PanelHost, id: number): CourseDetailsPanel | undefined {
  const route = host.route
  return route?.type === "CourseDetails" && route.id === id ? route : undefined
}
