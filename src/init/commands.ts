import * as vscode from "vscode"

import type { CourseIdentifier, ExerciseMenuAction, PartMenuAction } from "../../shared/lib"
import {
  ExerciseMenuActionSchema,
  exerciseMenuCommand,
  PartMenuActionSchema,
  partMenuCommand,
} from "../../shared/lib"
import type { ActionContext, ReadyActionContext } from "../actions/types"
import { isReady } from "../actions/types"
import { SHOW_ERROR_DETAILS_COMMAND } from "../api/dialog"
import { requestWorkspaceTrust } from "../api/workspaceTrustPrompt"
import * as commands from "../commands"
import { EXTENSION_ID, TROUBLESHOOTING_URL } from "../config/constants"
import {
  ENROLL_ON_COURSE_COMMAND,
  SHOW_AI_USE_PROBLEM_COMMAND,
  SHOW_SUBMISSION_SIZE_COMMAND,
  TROUBLESHOOTING_COMMAND,
  TRUST_COURSE_WORKSPACE_COMMAND,
} from "../errors"
import { errorDetailsPanel, initializationErrorHelpPanel, nextPanelId } from "../panels/routes"
import { TmcPanel } from "../panels/TmcPanel"
import type { ExerciseTestController } from "../testing/exerciseTestController"
import { closeCompletedExercises } from "../ui/exerciseFolders"
import type { LoginOptions } from "../ui/loginScreens"
import { registeredSidebar } from "../ui/sidebar/sidebarView"
import { SIDEBAR_VIEW_ID } from "../ui/sidebar/viewId"
import { showAccountMenu } from "../ui/statusBarAccount"
import { cliFolder, Logger } from "../utilities"
import { openWebLink } from "../utilities/webLink"
import { openWalkthroughWhenRegistered, walkthroughProgressOf } from "../window/walkthrough"
import type { CommandFeedback, CommandTable, InstantUi } from "./commandTable"

const ACTION: CommandFeedback = { kind: "action" }

async function showSidebar(): Promise<void> {
  await vscode.commands.executeCommand(`${SIDEBAR_VIEW_ID}.focus`)
}

function instant(ui: InstantUi): CommandFeedback {
  return { kind: "instant", ui }
}

/** How each context-menu command shows that it runs, as the command it stands for does. */
const MENU_FEEDBACK: Record<ExerciseMenuAction | PartMenuAction, CommandFeedback> = {
  open: ACTION,
  runProgram: ACTION,
  runTests: ACTION,
  submit: ACTION,
  showResults: instant("panel"),
  submissionHistory: instant("panel"),
  submissionSize: instant("panel"),
  exercisePage: instant("browser"),
  modelSolution: instant("browser"),
  getHelp: instant("panel"),
  revealInExplorer: instant("view"),
  revealInOS: instant("fileManager"),
  copyLink: instant("clipboard"),
  download: ACTION,
  reset: ACTION,
  downloadAll: ACTION,
  openPage: instant("browser"),
  collapseAll: instant("view"),
  expandAll: instant("view"),
}

/**
 * Defines the commands that need nothing an activation builds.
 *
 * Call before the services are constructed: "Show Logs" and "Settings" are the only palette
 * entries not gated on `test-my-code:Initialized`. Every id here is left out of
 * {@link registerCommands}; defining one twice throws.
 */
export function registerServiceFreeCommands(table: CommandTable): void {
  const register: CommandTable["define"] = (id, feedback, run) => table.define(id, feedback, run)

  register("tmc.settings", instant("settings"), async () => {
    await vscode.commands.executeCommand("workbench.action.openSettings", `@ext:${EXTENSION_ID}`)
  })

  register("tmc.logs", instant("output"), async () => {
    Logger.show()
  })

  register(TROUBLESHOOTING_COMMAND, instant("browser"), async () => {
    await openWebLink(TROUBLESHOOTING_URL)
  })

  // Trust is the remedy for a refusal, so it must not wait for a ready activation.
  register(TRUST_COURSE_WORKSPACE_COMMAND, instant("modal"), () => requestWorkspaceTrust())

  register("tmc.debug", instant("output"), async () => {
    // With logging off, the channel `show` creates holds only how to turn it on.
    const isLogging = Logger.output !== undefined
    Logger.show()
    if (isLogging) {
      await vscode.commands.executeCommand("workbench.action.openActiveLogOutputFile")
    }
  })
}

/**
 * Defines the commands that need the startup state, i.e. everything except
 * {@link registerServiceFreeCommands}'s.
 *
 * A degraded activation still reaches `tmc.viewInitializationErrorHelp`, the one command that
 * needs an `ActionContext` but no service; every id after it requires `startup.kind === "ready"`.
 *
 * @param testController What `tmc.testExercise` runs tests through; `undefined` when the
 * activation is degraded.
 */
export function registerCommands(
  table: CommandTable,
  context: vscode.ExtensionContext,
  actionContext: ActionContext,
  testController: ExerciseTestController | undefined,
): void {
  Logger.info("Registering TMC VSCode commands")

  const register: CommandTable["define"] = (id, feedback, run) => table.define(id, feedback, run)

  register("tmc.viewInitializationErrorHelp", instant("panel"), () => {
    TmcPanel.renderMain(
      context,
      actionContext,
      initializationErrorHelpPanel(actionContext, context),
    )
  })

  register(SHOW_ERROR_DETAILS_COMMAND, instant("panel"), (detailsId: unknown) => {
    if (typeof detailsId === "string") {
      TmcPanel.renderBeside(
        context,
        actionContext,
        errorDetailsPanel(detailsId, cliFolder(context)),
        undefined,
      )
    }
  })

  if (!isReady(actionContext)) {
    return
  }
  // A handler outlives this call, and narrowing does not survive into a closure.
  const readyContext: ReadyActionContext = actionContext

  register("tmcTreeView.refreshCourses", ACTION, async () => commands.refreshCourses(readyContext))

  // The palette's Add Course and the screen's are one flow.
  const showAddCourse = (): void =>
    TmcPanel.renderMain(context, readyContext, { id: nextPanelId(), type: "AddCourse" })
  register("tmc.addNewCourse", instant("panel"), showAddCourse)
  register("tmc.showAddCourse", instant("panel"), showAddCourse)

  register("tmc.changeTmcDataPath", instant("fileDialog"), async () =>
    commands.changeTmcDataPath(readyContext),
  )

  register("tmc.cleanExercise", ACTION, async (resource: vscode.Uri | undefined) =>
    commands.cleanExercise(readyContext, resource),
  )

  register("tmc.closeExercise", ACTION, async (resource: vscode.Uri | undefined) =>
    commands.closeExercise(readyContext, resource),
  )

  register("tmc.courseDetails", instant("view"), async (courseId?: CourseIdentifier) => {
    if (courseId && readyContext.startup.userData.getCourse(courseId).ok) {
      await registeredSidebar()?.pickCourse(courseId)
    }
    await showSidebar()
  })
  register("tmc.myCourses", instant("view"), showSidebar)

  register("tmc.closeCompletedExercises", ACTION, async (given?: CourseIdentifier) => {
    const courseId =
      given ??
      (await commands.pickCourse(readyContext, {
        title: "Close Completed Exercises",
        placeHolder: "Which course's completed exercises do you want to close?",
      }))
    if (courseId) {
      await closeCompletedExercises(readyContext, courseId)
    }
  })

  register(ENROLL_ON_COURSE_COMMAND, instant("browser"), async (courseId?: CourseIdentifier) =>
    commands.enrollOnCourse(readyContext, courseId),
  )

  register("tmc.openExerciseMaterial", instant("browser"), async (uri?: vscode.Uri) =>
    commands.openExerciseMaterial(readyContext, uri),
  )

  register("tmc.downloadNewExercises", ACTION, async (courseId?: CourseIdentifier) =>
    commands.downloadNewExercises(readyContext, courseId),
  )

  register("tmc.downloadAllExercises", ACTION, async (courseId?: CourseIdentifier) =>
    commands.downloadExercisesOfCourse(readyContext, courseId),
  )

  register(
    "tmc.downloadOldSubmission",
    instant("panel"),
    async (resource: vscode.Uri | undefined) =>
      commands.downloadOldSubmission(readyContext, resource),
  )

  register("tmc.logout", ACTION, async () => commands.logout(readyContext))

  register("tmc.openCourseWorkspace", ACTION, async (courseId?: CourseIdentifier) =>
    commands.openCourseWorkspace(readyContext, courseId),
  )

  register("tmc.openTMCExercisesFolder", instant("fileManager"), async () =>
    commands.openExercisesFolder(readyContext),
  )

  register("tmc.openNextExercise", ACTION, async (resource: vscode.Uri | undefined) =>
    commands.openNextExercise(readyContext, resource),
  )

  register("tmc.pasteExercise", instant("panel"), async (resource: vscode.Uri | undefined) =>
    commands.pasteExercise(readyContext, resource),
  )

  register("tmc.removeCourse", instant("modal"), async (courseId?: CourseIdentifier) =>
    commands.removeCourse(readyContext, courseId),
  )

  register("tmc.resetExercise", ACTION, async (resource: vscode.Uri | undefined) =>
    commands.resetExercise(readyContext, resource),
  )

  register("tmc.runProgram", ACTION, async (resource: vscode.Uri | undefined) =>
    commands.runProgram(readyContext, resource),
  )

  register("tmc.showAccountMenu", instant("quickPick"), async () =>
    showAccountMenu(readyContext.dialog, readyContext.authState.session),
  )

  register(
    "tmc.revealExerciseInSidebar",
    instant("view"),
    async (resource: vscode.Uri | undefined) =>
      commands.revealExerciseInSidebar(readyContext, resource),
  )

  register("tmc.showExerciseResults", instant("panel"), async (resource: vscode.Uri | undefined) =>
    commands.showExerciseResults(readyContext, resource),
  )

  register(SHOW_SUBMISSION_SIZE_COMMAND, instant("panel"), (resource: vscode.Uri | undefined) =>
    commands.showSubmissionSize(readyContext, resource),
  )

  register("tmc.showWelcome", instant("walkthrough"), () =>
    openWalkthroughWhenRegistered(() => walkthroughProgressOf(readyContext)),
  )

  // Also run with arguments that are no `LoginOptions`, such as a file's uri.
  register("tmc.showMoocLogin", instant("panel"), async (options?: LoginOptions) =>
    commands.login(readyContext, { isAddingCourse: options?.isAddingCourse === true }),
  )

  register("tmc.showModelSolution", instant("browser"), async (resource: vscode.Uri | undefined) =>
    commands.showModelSolution(readyContext, resource),
  )

  register(SHOW_AI_USE_PROBLEM_COMMAND, instant("view"), async () => {
    if (!(await readyContext.startup.aiUseGate.showProblem())) {
      void readyContext.dialog.notification("Nothing is blocking this exercise anymore.")
    }
  })

  register("tmc.submitExercise", ACTION, async (resource: vscode.Uri | undefined) =>
    commands.submitExercise(readyContext, resource, testController),
  )

  register("tmc.switchWorkspace", instant("quickPick"), async () =>
    commands.switchWorkspace(readyContext),
  )

  register("tmc.testExercise", ACTION, async (resource: vscode.Uri | undefined) =>
    commands.testExercise(readyContext, testController, resource),
  )

  register(
    "tmc.updateExercises",
    ACTION,
    async (mode?: "silent" | "loud", isRequested?: boolean, courseHome?: CourseIdentifier) =>
      commands.updateExercises(readyContext, mode, isRequested, courseHome),
  )

  register("tmc.wipe", instant("modal"), async () => commands.wipe(readyContext, context))

  for (const action of ExerciseMenuActionSchema.options) {
    register(exerciseMenuCommand(action), MENU_FEEDBACK[action], async (target: unknown) =>
      commands.runExerciseMenuAction(readyContext, target, action),
    )
  }
  for (const action of PartMenuActionSchema.options) {
    register(partMenuCommand(action), MENU_FEEDBACK[action], async (target: unknown) =>
      commands.runPartMenuAction(readyContext, target, action),
    )
  }

  // The test item menu hands over the item, which the exercise commands would read as a path.
  register("tmc.testing.pasteExercise", instant("panel"), (item: vscode.TestItem | undefined) =>
    vscode.commands.executeCommand("tmc.pasteExercise", testController?.exerciseUriOf(item)),
  )
}
