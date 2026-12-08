import * as vscode from "vscode"

import type { CourseIdentifier } from "../../shared/lib"
import { LocalCourseData } from "../../shared/lib"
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
import { openCourseId } from "../ui/courseHome"
import type { LoginOptions } from "../ui/loginScreens"
import { showAccountMenu } from "../ui/statusBarAccount"
import { showExerciseActions } from "../ui/statusBarExercise"
import * as treeCommands from "../ui/treeview/treeCommands"
import type { BrowserExercisesTreeItem, CoursesTreeItem } from "../ui/treeview/treeview"
import { COURSES_VIEW_ID, CourseTreeItem, ExerciseTreeItem } from "../ui/treeview/treeview"
import { cliFolder, Logger } from "../utilities"
import { openWebLink } from "../utilities/webLink"
import { openWalkthroughWhenRegistered, walkthroughProgressOf } from "../window/walkthrough"
import type { CommandFeedback, CommandTable, InstantUi } from "./commandTable"

/** A course command's argument: a course id from code, or the Courses view item it runs on. */
type CourseTarget = CourseIdentifier | CourseTreeItem

function courseIdOf(target: CourseTarget | undefined): CourseIdentifier | undefined {
  return target instanceof CourseTreeItem ? target.courseId : target
}

/** An exercise command's argument: a file in the exercise, or its Courses view row. */
type ExerciseTarget = vscode.Uri | ExerciseTreeItem

function resourceOf(target: ExerciseTarget | undefined): vscode.Uri | undefined {
  return target instanceof ExerciseTreeItem ? target.exerciseUri : target
}

const ACTION: CommandFeedback = { kind: "action" }

function instant(ui: InstantUi): CommandFeedback {
  return { kind: "instant", ui }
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

  register("tmc.cleanExercise", ACTION, async (target: ExerciseTarget | undefined) =>
    commands.cleanExercise(readyContext, resourceOf(target)),
  )

  register("tmc.closeExercise", ACTION, async (resource: vscode.Uri | undefined) =>
    commands.closeExercise(readyContext, resource),
  )

  const showCourseHome = (courseId: CourseIdentifier): void =>
    TmcPanel.renderMain(context, readyContext, {
      id: nextPanelId(),
      type: "CourseDetails",
      courseId,
    })

  register("tmc.courseDetails", instant("panel"), async (target?: CourseTarget) => {
    const courseId =
      courseIdOf(target) ??
      (await commands.pickCourse(readyContext, {
        title: "Open Course Home",
        placeHolder: "Which course do you want to open?",
      }))
    if (courseId) {
      showCourseHome(courseId)
    }
    if (target instanceof CourseTreeItem) {
      await readyContext.coursesTree.expandCourse(target.courseId)
    }
  })

  register("tmc.dismissNewExercises", ACTION, async (target: CourseTreeItem) =>
    treeCommands.dismissNewExercises(readyContext, target.courseId),
  )

  register("tmc.closeCompletedExercises", ACTION, async (target?: CourseTarget) => {
    const courseId =
      courseIdOf(target) ??
      (await commands.pickCourse(readyContext, {
        title: "Close Completed Exercises",
        placeHolder: "Which course's completed exercises do you want to close?",
      }))
    if (courseId) {
      await treeCommands.closeCompletedExercises(readyContext, courseId)
    }
  })

  register(
    "tmc.downloadExercises",
    ACTION,
    async (row?: CoursesTreeItem, rows?: CoursesTreeItem[]) =>
      treeCommands.downloadExercises(readyContext, treeCommands.targetRows(row, rows)),
  )

  register("tmc.openExercises", ACTION, async (row?: CoursesTreeItem, rows?: CoursesTreeItem[]) =>
    treeCommands.openExercises(readyContext, treeCommands.targetRows(row, rows)),
  )

  register("tmc.closeExercises", ACTION, async (row?: CoursesTreeItem, rows?: CoursesTreeItem[]) =>
    treeCommands.closeExercises(readyContext, treeCommands.targetRows(row, rows)),
  )

  register(ENROLL_ON_COURSE_COMMAND, instant("browser"), async (target?: CourseTarget) =>
    commands.enrollOnCourse(readyContext, courseIdOf(target)),
  )

  register(
    "tmc.openExerciseMaterial",
    instant("browser"),
    async (target?: CoursesTreeItem | BrowserExercisesTreeItem | vscode.Uri) =>
      treeCommands.openExerciseMaterial(readyContext, target),
  )

  register("tmc.updateCourseExercises", ACTION, async (row: CoursesTreeItem) =>
    treeCommands.updateCourseExercises(readyContext, row),
  )

  register("tmc.downloadNewExercises", ACTION, async (target?: CourseTarget) =>
    commands.downloadNewExercises(readyContext, courseIdOf(target)),
  )

  register("tmc.downloadAllExercises", ACTION, async (target?: CourseTarget) =>
    commands.downloadExercisesOfCourse(readyContext, courseIdOf(target)),
  )

  register(
    "tmc.downloadOldSubmission",
    instant("panel"),
    async (target: ExerciseTarget | undefined) =>
      commands.downloadOldSubmission(readyContext, resourceOf(target)),
  )

  register("tmc.logout", ACTION, async () => commands.logout(readyContext))

  // The course home of the course at hand: the open workspace's, or the only one. With several
  // and none open, the Courses view lists them to pick from.
  register("tmc.myCourses", instant("view"), async () => {
    const courses = readyContext.startup.userData.getCourses()
    const [onlyCourse, ...otherCourses] = courses
    const courseId =
      openCourseId(readyContext) ??
      (onlyCourse && otherCourses.length === 0
        ? LocalCourseData.getCourseId(onlyCourse)
        : undefined)
    await vscode.commands.executeCommand(`${COURSES_VIEW_ID}.focus`)
    if (courseId) {
      showCourseHome(courseId)
    }
  })

  register("tmc.openCourseWorkspace", ACTION, async (target?: CourseTarget) =>
    commands.openCourseWorkspace(readyContext, courseIdOf(target)),
  )

  register("tmc.openTMCExercisesFolder", instant("fileManager"), async () =>
    commands.openExercisesFolder(readyContext),
  )

  register("tmc.openNextExercise", ACTION, async (target: ExerciseTarget | undefined) =>
    commands.openNextExercise(readyContext, resourceOf(target)),
  )

  register("tmc.pasteExercise", instant("panel"), async (target: ExerciseTarget | undefined) =>
    commands.pasteExercise(readyContext, resourceOf(target)),
  )

  register(
    "tmc.revealInCoursesView",
    instant("view"),
    async (target: ExerciseTarget | undefined) => {
      const uri = resourceOf(target) ?? vscode.window.activeTextEditor?.document.uri
      if (uri && !(await readyContext.coursesTree.revealExercise(uri))) {
        void readyContext.dialog.notification("This exercise is not in the Courses view.")
      }
    },
  )

  register("tmc.removeCourse", instant("modal"), async (target?: CourseTarget) =>
    commands.removeCourse(readyContext, courseIdOf(target)),
  )

  register("tmc.resetExercise", ACTION, async (target: ExerciseTarget | undefined) =>
    commands.resetExercise(readyContext, resourceOf(target)),
  )

  register("tmc.showAccountMenu", instant("quickPick"), async () =>
    showAccountMenu(readyContext.dialog, readyContext.authState.session),
  )

  register(
    "tmc.showExerciseActions",
    instant("quickPick"),
    async (resource: vscode.Uri | undefined) =>
      showExerciseActions(
        readyContext.dialog,
        readyContext.startup,
        readyContext.authState.loggedIn,
        resource,
      ),
  )

  register(
    "tmc.showExerciseResults",
    instant("panel"),
    async (target: ExerciseTarget | undefined) =>
      commands.showExerciseResults(readyContext, resourceOf(target)),
  )

  register(SHOW_SUBMISSION_SIZE_COMMAND, instant("panel"), (target: ExerciseTarget | undefined) =>
    commands.showSubmissionSize(readyContext, resourceOf(target)),
  )

  register("tmc.showWelcome", instant("walkthrough"), () =>
    openWalkthroughWhenRegistered(() => walkthroughProgressOf(readyContext)),
  )

  // Also run from the Courses view's exercise menu, whose row is no `LoginOptions`.
  register("tmc.showMoocLogin", instant("panel"), async (options?: LoginOptions) =>
    commands.login(readyContext, { isAddingCourse: options?.isAddingCourse === true }),
  )

  register(
    "tmc.showModelSolution",
    instant("browser"),
    async (target: ExerciseTarget | undefined) =>
      commands.showModelSolution(readyContext, resourceOf(target)),
  )

  register(SHOW_AI_USE_PROBLEM_COMMAND, instant("view"), async () => {
    if (!(await readyContext.startup.aiUseGate.showProblem())) {
      void readyContext.dialog.notification("Nothing is blocking this exercise anymore.")
    }
  })

  register("tmc.submitExercise", ACTION, async (target: ExerciseTarget | undefined) =>
    commands.submitExercise(readyContext, resourceOf(target), testController),
  )

  register("tmc.switchWorkspace", instant("quickPick"), async () =>
    commands.switchWorkspace(readyContext),
  )

  register("tmc.testExercise", ACTION, async (target: ExerciseTarget | undefined) =>
    commands.testExercise(readyContext, testController, resourceOf(target)),
  )

  register(
    "tmc.updateExercises",
    ACTION,
    async (mode?: "silent" | "loud", isRequested?: boolean, courseHome?: CourseIdentifier) =>
      commands.updateExercises(readyContext, mode, isRequested, courseHome),
  )

  register("tmc.wipe", instant("modal"), async () => commands.wipe(readyContext, context))

  // The test item menu hands over the item, which the exercise commands would read as a path.
  register("tmc.testing.pasteExercise", instant("panel"), (item: vscode.TestItem | undefined) =>
    vscode.commands.executeCommand("tmc.pasteExercise", testController?.exerciseUriOf(item)),
  )
}
