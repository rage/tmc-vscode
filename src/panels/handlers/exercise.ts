import type { Result } from "ts-results"
import { Err, Ok } from "ts-results"
import * as vscode from "vscode"

import type {
  ExerciseSubmissionPanel,
  RestoreOutcome,
  SubmissionHistoryEntry,
} from "../../../shared/lib"
import { ActionKeys, LocalCourseData } from "../../../shared/lib"
import * as actions from "../../actions"
import type { ReadyActionContext } from "../../actions/types"
import { reportFailureIn, withOperation } from "../../api/withOperation"
import { actionRegistry } from "../../ui/actionRegistry"
import { openCourseExercises } from "../../ui/exerciseFolders"
import { showExerciseSourceFile } from "../../ui/exerciseSourceFile"
import { showCourseHomeAfterLastExercise } from "../../ui/lastExerciseReached"
import { Logger, PROSE_LOCALE } from "../../utilities"
import { restoreSubmission } from "../restoreSubmission"
import type { HandlerMap, PanelHost } from "../router"
import { screenFailureSink } from "../screenFailures"

/** VS Code's own command that reveals the Test Results view with the latest run. */
const SHOW_TEST_OUTPUT_COMMAND = "testing.showMostRecentOutput"

const EXERCISE_ACTION_COMMANDS = {
  runTests: "tmc.testExercise",
  submit: "tmc.submitExercise",
  openNextExercise: "tmc.openNextExercise",
} as const

/** The submission screen's messages. */
export const exerciseHandlers = {
  pasteExercise: {
    requiresReady: true,
    async handle(message, { host, actionContext }): Promise<Result<actions.PasteLink, Error>> {
      const shown = shownExercisePanel(host, message.sourcePanel.id)
      if (!shown) {
        Logger.warn("Ignoring a paste from a panel that is no longer shown")
        return Err(new Error("This exercise is no longer shown."))
      }
      // Silent: the panel that asked shows the failure, remedies included.
      return withOperation(
        actionContext.dialog,
        { failure: "Could not get a link to the exercise.", silent: true },
        () => actions.pasteExercise(actionContext, shown.exerciseId),
      )
    },
  },
  requestSubmissionHistory: {
    requiresReady: true,
    async handle(
      message,
      { host, actionContext },
    ): Promise<Result<SubmissionHistoryEntry[], Error>> {
      const shown = shownExercisePanel(host, message.sourcePanel.id)
      if (!shown) {
        return Err(new Error("This exercise is no longer shown."))
      }
      const listed = await withOperation(
        actionContext.dialog,
        { failure: "Could not fetch old submissions.", silent: true },
        () => actions.listOldSubmissions(actionContext, shown.exerciseId),
      )
      if (listed.err) {
        return listed
      }
      rememberListing(shown.id, listed.val)
      return Ok(actions.submissionHistory(listed.val, new Date(), PROSE_LOCALE))
    },
  },
  restoreSubmission: {
    requiresReady: true,
    async handle(message, { host, actionContext }): Promise<Result<RestoreOutcome, Error>> {
      const shown = shownExercisePanel(host, message.sourcePanel.id)
      if (!shown) {
        return Err(new Error("This exercise is no longer shown."))
      }
      const exercise = actionContext.startup.workspaceManager.getExercise(shown.exerciseId)
      if (!exercise) {
        return Err(new Error("This exercise is no longer downloaded. Open it to restore."))
      }
      // The webview names an entry of the host's own listing, never a submission of its choosing.
      const submission = listings
        .get(shown.id)
        ?.find((listed) => actions.oldSubmissionKey(listed) === message.key)
      if (!submission) {
        return Err(new Error("That submission is no longer listed. Refresh the history."))
      }
      return withOperation(
        actionContext.dialog,
        { failure: "Could not restore the submission.", silent: true },
        () =>
          restoreSubmission(actionContext, exercise, submission, () =>
            host.post({
              type: "restoreConfirmed",
              target: { id: shown.id, type: shown.type },
              key: message.key,
            }),
          ),
      )
    },
  },
  keepWaitingForGrading: {
    requiresReady: true,
    async handle(message, { host, actionContext }): Promise<Result<undefined, Error>> {
      const shown = shownExercisePanel(host, message.sourcePanel.id)
      if (!shown) {
        return Err(new Error("This submission is no longer shown."))
      }
      const waited = await actions.keepWaitingForGrading(actionContext, message.sourcePanel.id)
      if (waited.err) {
        return waited
      }
      const shownIn = screenFailureSink(host, shown)
      for (const { headline, error } of waited.val.warnings) {
        reportFailureIn(actionContext.dialog, shownIn, headline, error)
      }
      return Ok(undefined)
    },
  },
  sendFeedback: {
    requiresReady: true,
    async handle(message, { host, actionContext }): Promise<Result<undefined, Error>> {
      if (!shownExercisePanel(host, message.sourcePanel.id)) {
        return Err(new Error("This submission is no longer shown."))
      }
      const sent = await actionRegistry.start(
        {
          key: ActionKeys.screen(message.sourcePanel.id, "feedback"),
          label: "Sending your feedback",
          feedback: { kind: "statusBar" },
          whenRunning: "reject",
          busyMessage: "This submission's feedback is already being sent.",
          doneLabel: "Feedback sent",
        },
        () =>
          actions.sendSubmissionFeedback(actionContext, message.sourcePanel.id, message.answers),
      )
      if (sent.err) {
        Logger.error("Failed to send the submission feedback", sent.val)
        return sent
      }
      return Ok(undefined)
    },
  },
  exerciseAction: {
    requiresReady: true,
    async handle(message, { host, actionContext }): Promise<void> {
      const shown = shownExercisePanel(host, message.sourcePanel.id)
      if (!shown) {
        Logger.warn("Ignoring an exercise action from a panel that is no longer shown")
        return
      }
      const { dialog } = actionContext
      const shownIn = screenFailureSink(host, shown)
      if (message.action === "showTestOutput") {
        await vscode.commands.executeCommand(SHOW_TEST_OUTPUT_COMMAND)
        return
      }
      if (message.action === "openCourseHome") {
        const stored = actionContext.startup.userData.getExercise(shown.exerciseId)
        if (stored.err) {
          reportFailureIn(dialog, shownIn, "This exercise is no longer in its course.")
          return
        }
        await showCourseHomeAfterLastExercise(LocalCourseData.getCourseId(stored.val.course))
        return
      }
      if (message.action === "openExercise") {
        const stored = actionContext.startup.userData.getExercise(shown.exerciseId)
        if (stored.err) {
          reportFailureIn(dialog, shownIn, "This exercise is no longer in its course.")
          return
        }
        const courseId = LocalCourseData.getCourseId(stored.val.course)
        const showOnDisk = async (): Promise<void> => {
          const onDisk = actionContext.startup.workspaceManager.getExercise(shown.exerciseId)
          if (onDisk) {
            await showExerciseSourceFile(actionContext, onDisk)
          }
        }
        await openCourseExercises(
          actionContext,
          courseId,
          [shown.exerciseId],
          "coursesView",
          shownIn,
          showOnDisk,
        )
        return
      }
      const exercise = actionContext.startup.workspaceManager.getExercise(shown.exerciseId)
      if (!exercise) {
        reportFailureIn(dialog, shownIn, "This exercise is no longer downloaded.")
        return
      }
      if (message.action === "logInToSubmit") {
        // The button is done once the login screen shows; the login runs as long as it takes.
        void logInThenSubmit(actionContext, exercise.uri).catch((e: unknown) =>
          Logger.error("Logging in to submit failed", e),
        )
        return
      }
      await vscode.commands.executeCommand(EXERCISE_ACTION_COMMANDS[message.action], exercise.uri)
      if (message.action === "openNextExercise") {
        // The result is done with once the next exercise is open, and the button said so meanwhile.
        host.closeSidePanel()
      }
    },
  },
  copyToClipboard: {
    requiresReady: false,
    async handle(message): Promise<Result<undefined, unknown>> {
      try {
        await vscode.env.clipboard.writeText(message.text)
        return Ok(undefined)
      } catch (error) {
        Logger.error("Failed to copy to the clipboard", error)
        return Err(error)
      }
    },
  },
} satisfies Partial<HandlerMap>

async function logInThenSubmit(
  actionContext: ReadyActionContext,
  exerciseUri: vscode.Uri,
): Promise<void> {
  const isLoggedIn =
    actionContext.authState.loggedIn ||
    (await vscode.commands.executeCommand("tmc.showMoocLogin")) === "loggedIn"
  if (isLoggedIn) {
    await vscode.commands.executeCommand("tmc.submitExercise", exerciseUri)
  }
}

/** The submissions each panel's History last listed, by panel id; the newest panels only. */
const listings = new Map<number, actions.OldSubmission[]>()

const LISTINGS_KEPT = 10

function rememberListing(panelId: number, submissions: actions.OldSubmission[]): void {
  listings.delete(panelId)
  listings.set(panelId, submissions)
  for (const oldest of listings.keys()) {
    if (listings.size <= LISTINGS_KEPT) {
      break
    }
    listings.delete(oldest)
  }
}

/**
 * The submission panel `host` shows, if it is still panel `id`.
 *
 * The host acts on its own copy of the panel rather than one the webview sends: the panel
 * names files it reads and a backend it talks to.
 */
function shownExercisePanel(host: PanelHost, id: number): ExerciseSubmissionPanel | undefined {
  const route = host.route
  return route?.type === "ExerciseSubmission" && route.id === id ? route : undefined
}
