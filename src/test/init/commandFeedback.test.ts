import * as fs from "fs"
import * as path from "path"

import { Ok } from "ts-results"
import { vi } from "vitest"

import type { LocalCourseData } from "../../../shared/lib"
import type { ReadyActionContext } from "../../actions/types"
import type Dialog from "../../api/dialog"
import type Langs from "../../api/langs"
import type { WorkspaceExercise } from "../../api/workspaceManager"
import type WorkspaceManager from "../../api/workspaceManager"
import type Resources from "../../config/resources"
import type { UserData } from "../../config/userdata"
import { manifestCommandsOf } from "../../init/commandTable"
import type { CommandTable } from "../../init/commandTable"
import type { ExerciseTestController } from "../../testing/exerciseTestController"
import { FEEDBACK_DELAY_MS } from "../../ui/actionProgress"
import { tmcCourseExercise, tmcLocalCourse } from "../fixtures/courses"
import { idOfTmcCourse, idOfTmcExercise } from "../fixtures/identifiers"
import { exerciseLookupOver } from "../mocks/userdata"
import { manifest } from "../support/commandTable"

// Every command must show that it runs, and none may run twice at once: these tests hold each
// command to the feedback it declares, against a CLI and a network that never answer.

/**
 * The modules a command run touches, loaded afresh for each test: a command left hanging by one
 * test must not hold its keys in the next one's registry.
 */
async function loadModules() {
  vi.resetModules()
  return {
    vscode: await import("vscode"),
    commands: await import("../../init/commands"),
    commandTable: await import("../support/commandTable"),
    registry: await import("../../ui/actionRegistry"),
    submissionViews: (await import("../../ui/submissionViews")).submissionViews,
    submissionSizeScreens: (await import("../../ui/submissionSizeScreens")).submissionSizeScreens,
    TmcPanel: (await import("../../panels/TmcPanel")).TmcPanel,
    ExerciseStatus: (await import("../../api/workspaceManager")).ExerciseStatus,
    Logger: (await import("../../utilities")).Logger,
    createMockActionContext: (await import("../mocks/actionContext")).createMockActionContext,
  }
}

let modules: Awaited<ReturnType<typeof loadModules>>

/** The UI an instant command opened, by the `InstantUi` it declares. */
let shownUi: Set<string>

const COURSE_ID = idOfTmcCourse(42)
const course: LocalCourseData = tmcLocalCourse({
  exercises: [
    tmcCourseExercise({ id: 1, passed: true }),
    tmcCourseExercise({ id: 2, name: "part01-02" }),
  ],
  newExercises: [2],
})

function exercise(): WorkspaceExercise {
  return {
    id: idOfTmcExercise(1),
    courseId: COURSE_ID,
    backend: "tmc",
    courseSlug: "python-course",
    exerciseSlug: "part01-01_hello",
    status: modules.ExerciseStatus.Open,
    uri: modules.vscode.Uri.file("/tmc/python-course/part01-01_hello"),
  }
}

/** Never settles: a CLI process or a request that hangs. */
const never = (): Promise<never> => new Promise(() => {})

/** An object whose every method, besides those in `known`, hangs. */
function hanging<T>(known: Partial<Record<keyof T, unknown>> = {}): T {
  return new Proxy(known as object, {
    get: (target, prop) => (prop in target ? Reflect.get(target, prop) : vi.fn(never)),
  }) as T
}

/** A spy that records `ui` as shown and then waits on the student forever. */
function shows(ui: string): () => Promise<never> {
  return () => {
    shownUi.add(ui)
    return never()
  }
}

function contextHanging(): ReadyActionContext {
  const onDisk = exercise()
  const userData = hanging<UserData>({
    getCourses: () => [course],
    getCourse: () => Ok(course),
    getCourseBySlug: () => Ok(course),
    getExercise: exerciseLookupOver([course]),
    onDidChangeCourses: () => ({ dispose: () => {} }),
  })
  const dialog = hanging<Dialog>({
    selectItem: vi.fn(shows("quickPick")),
    confirm: vi.fn(shows("modal")),
    choose: vi.fn(shows("modal")),
    progressNotification: vi.fn(shows("progress")),
    notification: vi.fn(shows("notification")),
    errorNotification: vi.fn(shows("notification")),
    warningNotification: vi.fn(shows("notification")),
    reportError: vi.fn(shows("notification")),
    offer: vi.fn(shows("notification")),
    explicitConfirmation: vi.fn(shows("modal")),
    statusMessage: vi.fn(),
    noteSessionLost: () => false,
  })
  return {
    ...modules.createMockActionContext({
      startup: {
        langs: hanging<Langs>(),
        resources: hanging<Resources>({
          projectsDirectory: "/tmc",
          getWorkspaceFilePath: () => "/tmc/workspaces/python-course.code-workspace",
        }),
        userData,
        workspaceManager: hanging<WorkspaceManager>({
          activeExercise: onDisk,
          activeCourse: undefined,
          getExercise: () => onDisk,
          getExerciseContaining: () => onDisk,
          getExercisesByCourseSlug: () => [onDisk],
          getExercises: () => [onDisk],
          onDidChangeExercises: () => ({ dispose: () => {} }),
        }),
      },
    }),
    dialog,
  }
}

/** What each command is run with, as its usual entry point passes it; nothing when it takes none. */
const ARGUMENTS: Partial<Record<string, () => unknown[]>> = {
  "tmc.cleanExercise": () => [exercise().uri],
  "tmc.closeExercise": () => [exercise().uri],
  "tmc.courseDetails": () => [COURSE_ID],
  "tmc.closeCompletedExercises": () => [COURSE_ID],
  "tmc.enrollOnCourse": () => [COURSE_ID],
  "tmc.openExerciseMaterial": () => [exercise().uri],
  "tmc.downloadNewExercises": () => [COURSE_ID],
  "tmc.downloadAllExercises": () => [COURSE_ID],
  "tmc.downloadOldSubmission": () => [exercise().uri],
  "tmc.openCourseWorkspace": () => [COURSE_ID],
  "tmc.openNextExercise": () => [exercise().uri],
  "tmc.pasteExercise": () => [exercise().uri],
  "tmc.removeCourse": () => [COURSE_ID],
  "tmc.resetExercise": () => [exercise().uri],
  "tmc.revealExerciseInSidebar": () => [exercise().uri],
  "tmc.showExerciseResults": () => [exercise().uri],
  "tmc.showModelSolution": () => [exercise().uri],
  "tmc.showSubmissionSize": () => [exercise().uri],
  "tmc.submitExercise": () => [exercise().uri],
  "tmc.testExercise": () => [exercise().uri],
  "tmc.updateExercises": () => ["loud"],
  "tmc.showErrorDetails": () => ["details-1"],
  "tmc.sidebar.exercise.open": () => [{ tmcExercise: idOfTmcExercise(1) }],
  "tmc.sidebar.exercise.runProgram": () => [{ tmcExercise: idOfTmcExercise(1) }],
  "tmc.sidebar.exercise.runTests": () => [{ tmcExercise: idOfTmcExercise(1) }],
  "tmc.sidebar.exercise.submit": () => [{ tmcExercise: idOfTmcExercise(1) }],
  "tmc.sidebar.exercise.showResults": () => [{ tmcExercise: idOfTmcExercise(1) }],
  "tmc.sidebar.exercise.submissionHistory": () => [{ tmcExercise: idOfTmcExercise(1) }],
  "tmc.sidebar.exercise.submissionSize": () => [{ tmcExercise: idOfTmcExercise(1) }],
  "tmc.sidebar.exercise.exercisePage": () => [{ tmcExercise: idOfTmcExercise(1) }],
  "tmc.sidebar.exercise.modelSolution": () => [{ tmcExercise: idOfTmcExercise(1) }],
  "tmc.sidebar.exercise.getHelp": () => [{ tmcExercise: idOfTmcExercise(1) }],
  "tmc.sidebar.exercise.revealInExplorer": () => [{ tmcExercise: idOfTmcExercise(1) }],
  "tmc.sidebar.exercise.revealInOS": () => [{ tmcExercise: idOfTmcExercise(1) }],
  "tmc.sidebar.exercise.copyLink": () => [{ tmcExercise: idOfTmcExercise(1) }],
  "tmc.sidebar.exercise.download": () => [{ tmcExercise: idOfTmcExercise(1) }],
  "tmc.sidebar.exercise.reset": () => [{ tmcExercise: idOfTmcExercise(1) }],
  "tmc.sidebar.part.downloadAll": () => [{ tmcCourse: COURSE_ID, tmcPart: "part01" }],
  "tmc.sidebar.part.openPage": () => [{ tmcCourse: COURSE_ID, tmcPart: "part01" }],
}

/** Defines every command against a context whose CLI and network never answer. */
function defineAll(): CommandTable {
  const { vscode } = modules
  handlers = new Map<string, (...args: unknown[]) => unknown>()
  vi.spyOn(vscode.commands, "registerCommand").mockImplementation(((
    id: string,
    handler: (...args: unknown[]) => unknown,
  ) => {
    handlers.set(id, handler)
    return { dispose: vi.fn() }
  }) as typeof vscode.commands.registerCommand)
  const actionContext = contextHanging()
  const context = {
    subscriptions: [],
    extensionUri: vscode.Uri.file("/tmp/extension"),
    globalStorageUri: vscode.Uri.file("/tmp/global-storage"),
  } as unknown as import("vscode").ExtensionContext
  const table = modules.commandTable.commandTableFor(context, actionContext.dialog)
  modules.commands.registerServiceFreeCommands(table)
  const testController = hanging<ExerciseTestController>({
    exerciseUriOf: () => exercise().uri,
  })
  modules.commands.registerCommands(table, context, actionContext, testController)
  table.markActivated()
  return table
}

/** Each command's handler, as VS Code would dispatch it. */
let handlers: Map<string, (...args: unknown[]) => unknown>

/** Spies on what an instant command may open, recording it in {@link shownUi}. */
function watchInstantUi(): void {
  const { vscode, TmcPanel, Logger } = modules
  shownUi = new Set()
  vi.spyOn(TmcPanel, "renderMain").mockImplementation(() => void shownUi.add("panel"))
  vi.spyOn(TmcPanel, "renderSide").mockImplementation(() => void shownUi.add("panel"))
  vi.spyOn(TmcPanel, "renderBeside").mockImplementation(() => void shownUi.add("panel"))
  vi.spyOn(modules.submissionViews, "reveal").mockImplementation(() => void shownUi.add("panel"))
  vi.spyOn(modules.submissionSizeScreens, "open").mockImplementation(
    () => void shownUi.add("panel"),
  )
  vi.spyOn(vscode.tasks, "fetchTasks").mockImplementation(shows("modal"))
  vi.spyOn(vscode.window, "showQuickPick").mockImplementation(shows("quickPick"))
  vi.spyOn(vscode.window, "showOpenDialog").mockImplementation(shows("fileDialog"))
  vi.spyOn(vscode.window, "showInformationMessage").mockImplementation(shows("modal"))
  vi.spyOn(vscode.window, "showWarningMessage").mockImplementation(shows("modal"))
  vscode.env.openExternal = vi.fn(shows("browser"))
  vi.spyOn(Logger, "show").mockImplementation(() => void shownUi.add("output"))
  vi.spyOn(vscode.commands, "executeCommand").mockImplementation(async (id: string, ...args) => {
    if (id.endsWith(".focus")) {
      shownUi.add("view")
    } else if (id.startsWith("tmc.")) {
      return handlers.get(id)?.(...args)
    } else if (id.startsWith("workbench.action.openSettings")) {
      shownUi.add("settings")
    } else if (id === "workbench.action.openWalkthrough") {
      shownUi.add("walkthrough")
    } else if (id === "revealInExplorer") {
      shownUi.add("view")
    } else if (id === "revealFileInOS") {
      shownUi.add("fileManager")
    } else if (id.startsWith("workbench.view")) {
      shownUi.add("view")
    } else if (id === "workbench.trust.manage") {
      shownUi.add("modal")
    }
    return undefined
  })
}

const manifestIds = manifestCommandsOf(manifest()).map(({ command }) => command)

suite("command feedback", function () {
  beforeEach(async function () {
    modules = await loadModules()
    vi.useFakeTimers()
    watchInstantUi()
  })

  afterEach(function () {
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  test("every manifest command is defined, each with how it shows that it runs", function () {
    const table = defineAll()

    expect(table.definedIds.toSorted()).toEqual(manifestIds.toSorted())
    expect(manifestIds.filter((id) => table.feedbackOf(id) === undefined)).toEqual([])
  })

  test("only the command table registers commands with VS Code", function () {
    const root = path.join(__dirname, "..", "..")
    const registering = fs
      .readdirSync(root, { recursive: true, encoding: "utf8" })
      .filter((file) => file.endsWith(".ts") && !file.startsWith(`test${path.sep}`))
      .filter((file) =>
        fs.readFileSync(path.join(root, file), "utf8").includes("commands.registerCommand("),
      )

    // The light start's stand-ins only hand over to the full activation's table.
    expect(registering.toSorted()).toEqual([
      path.join("init", "commandTable.ts"),
      path.join("init", "deferredActivation.ts"),
    ])
  })

  test.each(manifestIds)(
    "%s shows that it runs before the CLI or the network answers",
    async function (id) {
      const { registry } = modules
      const table = defineAll()
      const feedback = table.feedbackOf(id)
      const started = new Set<string>()
      const duplicates: string[] = []
      registry.actionRegistry.onDidChange(() => {
        const keys = registry.actionRegistry.running
          .filter(({ isWaiting }) => !isWaiting)
          .map(({ key }) => key)
        keys.forEach((key) => started.add(key))
        duplicates.push(...keys.filter((key, index) => keys.indexOf(key) !== index))
      })

      void handlers.get(id)?.(...(ARGUMENTS[id]?.() ?? []))
      await vi.advanceTimersByTimeAsync(FEEDBACK_DELAY_MS)

      if (feedback?.kind === "instant") {
        // Or it answers at once, as when there is nothing to pick from, or goes straight on.
        const isAnswered =
          shownUi.has(feedback.ui) || shownUi.has("notification") || started.size > 0
        expect(isAnswered, `${feedback.ui} opened: ${[...shownUi].join(", ")}`).toBe(true)
        return
      }
      expect(started.size).toBeGreaterThan(0)

      void handlers.get(id)?.(...(ARGUMENTS[id]?.() ?? []))
      await vi.advanceTimersByTimeAsync(FEEDBACK_DELAY_MS)
      // A second run joins the first, waits for it, or is refused: no key ever runs twice.
      expect(duplicates).toEqual([])
    },
  )
})
