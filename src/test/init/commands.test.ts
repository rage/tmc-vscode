import * as fs from "fs"
import * as path from "path"

import { Ok } from "ts-results"
import { vi } from "vitest"
import * as vscode from "vscode"

import type { LocalCourseData } from "../../../shared/lib"
import type { ActionContext } from "../../actions/types"
import { isReady } from "../../actions/types"
import { errorDetails } from "../../api/errorDetails"
import type WorkspaceManager from "../../api/workspaceManager"
import * as commands from "../../commands"
import { EXTENSION_ID, EXTENSION_VERSION } from "../../config/constants"
import type Resources from "../../config/resources"
import type { UserData } from "../../config/userdata"
import { registerCommands, registerServiceFreeCommands } from "../../init/commands"
import { registerTesting } from "../../init/testing"
import { TmcPanel } from "../../panels/TmcPanel"
import { ExerciseTestController } from "../../testing/exerciseTestController"
import * as treeCommands from "../../ui/treeview/treeCommands"
import { CourseTreeItem, ExerciseTreeItem } from "../../ui/treeview/treeview"
import { Logger } from "../../utilities"
import type { WalkthroughMilestone } from "../../window/walkthrough"
import { tmcLocalCourse } from "../fixtures/courses"
import { idOfMoocCourse, idOfTmcCourse } from "../fixtures/identifiers"
import { createDegradedContext, createMockActionContext } from "../mocks/actionContext"
import { commandTableFor } from "../support/commandTable"

// Every command the extension registers, across `registerServiceFreeCommands`,
// `registerCommands` and `registerTesting`. Declared here rather than derived, so a command silently
// disappearing (or a new one arriving unreviewed) fails.
const expectedCommands = [
  "tmcTreeView.refreshCourses",
  "tmc.addNewCourse",
  "tmc.showAddCourse",
  "tmc.changeTmcDataPath",
  "tmc.cleanExercise",
  "tmc.closeExercise",
  "tmc.courseDetails",
  "tmc.dismissNewExercises",
  "tmc.closeCompletedExercises",
  "tmc.downloadExercises",
  "tmc.openExercises",
  "tmc.closeExercises",
  "tmc.openExerciseMaterial",
  "tmc.enrollOnCourse",
  "tmc.updateCourseExercises",
  "tmc.downloadNewExercises",
  "tmc.downloadAllExercises",
  "tmc.downloadOldSubmission",
  "tmc.logout",
  "tmc.myCourses",
  "tmc.openCourseWorkspace",
  "tmc.removeCourse",
  "tmc.revealInCoursesView",
  "tmc.settings",
  "tmc.openNextExercise",
  "tmc.openTMCExercisesFolder",
  "tmc.openTroubleshooting",
  "tmc.pasteExercise",
  "tmc.resetExercise",
  "tmc.showAccountMenu",
  "tmc.showAiUseProblem",
  "tmc.showExerciseActions",
  "tmc.showExerciseResults",
  "tmc.showSubmissionSize",
  "tmc.showWelcome",
  "tmc.showMoocLogin",
  "tmc.showModelSolution",
  "tmc.submitExercise",
  "tmc.switchWorkspace",
  "tmc.testExercise",
  "tmc.testing.pasteExercise",
  "tmc.trustCourseWorkspace",
  "tmc.updateExercises",
  "tmc.logs",
  "tmc.debug",
  "tmc.wipe",
  "tmc.viewInitializationErrorHelp",
  "tmc.showErrorDetails",
]

// Of those, the ones that reach no service, so a failed activation can still offer them:
// `registerServiceFreeCommands`'s, plus the help screen's, which need an `ActionContext` but no
// service and so stay in `registerCommands`.
const expectedDegradedCommands = [
  "tmc.settings",
  "tmc.logs",
  "tmc.openTroubleshooting",
  "tmc.debug",
  "tmc.trustCourseWorkspace",
  "tmc.viewInitializationErrorHelp",
  "tmc.showErrorDetails",
]

// What `registerServiceFreeCommands` registers on its own, regardless of startup state.
const expectedServiceFreeCommands = [
  "tmc.settings",
  "tmc.logs",
  "tmc.openTroubleshooting",
  "tmc.debug",
  "tmc.trustCourseWorkspace",
]

/** A ready context outside any course workspace, holding `courses`. */
function contextWithCourses(courses: LocalCourseData[]): ActionContext {
  return createMockActionContext({
    startup: {
      userData: { getCourses: () => courses } as unknown as UserData,
      workspaceManager: { activeCourse: undefined } as unknown as WorkspaceManager,
    },
  })
}

function registerAndCollect(actionContext: ActionContext = createMockActionContext()): {
  ids: string[]
  serviceFreeIds: string[]
  handlers: Map<string, (...args: unknown[]) => Promise<unknown>>
  context: vscode.ExtensionContext
  actionContext: ActionContext
} {
  const handlers = new Map<string, (...args: unknown[]) => Promise<unknown>>()
  const registerCommand = vi.spyOn(vscode.commands, "registerCommand").mockImplementation(((
    id: string,
    handler: (...args: unknown[]) => Promise<unknown>,
  ) => {
    handlers.set(id, handler)
    return { dispose: vi.fn() }
    // oxlint-disable-next-line typescript/no-explicit-any
  }) as any)
  const context = {
    subscriptions: [],
    extensionUri: vscode.Uri.file("/tmp/extension"),
    globalStorageUri: vscode.Uri.file("/tmp/global-storage"),
  } as unknown as vscode.ExtensionContext

  const table = commandTableFor(context, actionContext.dialog)
  registerServiceFreeCommands(table)
  const serviceFreeIds = table.definedIds
  const testController = isReady(actionContext)
    ? registerTesting(context, {
        ...actionContext,
        startup: {
          ...actionContext.startup,
          workspaceManager: {
            activeCourse: undefined,
            onDidChangeExercises: () => ({ dispose: vi.fn() }),
          } as unknown as WorkspaceManager,
        },
      })
    : undefined
  registerCommands(table, context, actionContext, testController)
  table.markActivated()
  registerCommand.mockRestore()
  return { ids: table.definedIds, serviceFreeIds, handlers, context, actionContext }
}

/** A menu item: a command, or a submenu (`tmc.exercise`) whose own items are a menu too. */
interface MenuEntry {
  command?: string
  submenu?: string
  when?: string
}

interface Walkthrough {
  id: string
  steps: {
    id: string
    description: string
    media: { markdown?: string; svg?: string; image?: string }
    completionEvents?: string[]
  }[]
}

function packageJson(): {
  name: string
  publisher: string
  version: string
  contributes: {
    commands: { command: string; icon?: unknown }[]
    submenus?: { id: string }[]
    keybindings?: { command: string; key: string; when?: string }[]
    menus: Record<string, MenuEntry[]>
    viewsWelcome?: { contents: string; when?: string }[]
    walkthroughs?: Walkthrough[]
  }
} {
  return JSON.parse(
    fs.readFileSync(path.join(__dirname, "..", "..", "..", "package.json"), "utf8"),
  ) as ReturnType<typeof packageJson>
}

/** The commands a markdown string's `command:` links run. */
function linkedCommands(markdown: string): string[] {
  return [...markdown.matchAll(/command:([\w.-]+)/g)].flatMap((m) => m[1] ?? [])
}

function declaredCommands(): string[] {
  return packageJson().contributes.commands.map((x) => x.command)
}

function declaredCommandIcons(): unknown[] {
  return packageJson().contributes.commands.flatMap((x) => (x.icon === undefined ? [] : [x.icon]))
}

function commandPalette(): MenuEntry[] {
  return packageJson().contributes.menus.commandPalette ?? []
}

// Menus attached to a file, whose `when` therefore carries the gates the same
// command needs when it is reached from the palette instead.
const resourceMenus = ["explorer/context", "editor/title", "tmc.exercise"]

// Comparing term sets rather than strings lets the palette and the menus spell the
// same gate in a different order.
function whenTerms(when: string | undefined): string[] {
  return (when ?? "")
    .split(/&&|\|\|/)
    .map((x) => x.trim())
    .filter((x) => x.length > 0)
}

afterEach(function () {
  vi.restoreAllMocks()
})

suite("registerCommands", function () {
  test("registers exactly the expected command set", function () {
    const { ids } = registerAndCollect()
    expect(ids.toSorted()).toEqual(expectedCommands.toSorted())
  })

  // Pins the partition, not just the union: nothing `registerCommands` also registers may be here.
  test("registerServiceFreeCommands registers exactly the ids that need no service", function () {
    const { serviceFreeIds } = registerAndCollect()
    expect(serviceFreeIds.toSorted()).toEqual(expectedServiceFreeCommands.toSorted())
  })

  test("a failed activation registers only the commands it can still run", function () {
    const { ids } = registerAndCollect(createDegradedContext())
    expect(ids.toSorted()).toEqual(expectedDegradedCommands.toSorted())
  })

  test("registers no command twice", function () {
    for (const context of [createMockActionContext(), createDegradedContext()]) {
      const { ids } = registerAndCollect(context)
      expect(ids).toHaveLength(new Set(ids).size)
    }
  })

  // A command declared in package.json but never registered fails only when the
  // user runs it; one registered but not declared never shows up in the palette.
  test("the registered set and package.json's declarations agree", function () {
    const { ids } = registerAndCollect()
    expect(declaredCommands().toSorted()).toEqual(ids.toSorted())
  })

  // Unregistering a command does not take its menu entries away: without a gate the
  // user picks one and gets "command not found" instead of nothing at all.
  test("every menu entry a failed activation cannot run is gated on the state", function () {
    const stillRegistered = new Set(expectedDegradedCommands)
    const { menus } = packageJson().contributes
    const ungated = Object.entries(menus).flatMap(([menu, entries]) =>
      entries
        .filter((entry) => entry.command === undefined || !stillRegistered.has(entry.command))
        .filter(
          (entry) =>
            entry.when !== "false" && !whenTerms(entry.when).includes("test-my-code:Initialized"),
        )
        .map((entry) => `${menu}: ${entry.command ?? entry.submenu}`),
    )
    expect(ungated).toEqual([])
  })

  // Without "limited", VS Code disables the extension in Restricted Mode, Courses view and all.
  test("runs in Restricted Mode, ignoring a workspace's JDK setting there", function () {
    const manifest = JSON.parse(
      fs.readFileSync(path.join(__dirname, "..", "..", "..", "package.json"), "utf8"),
    )
    expect(manifest.capabilities.untrustedWorkspaces).toMatchObject({
      supported: "limited",
      restrictedConfigurations: ["testMyCode.javaHome"],
    })
  })

  // The device flow is the only login left; nothing may register a TMC
  // username/password login again.
  test("registers no tmc login command", function () {
    const { ids } = registerAndCollect()
    expect(ids).not.toContain("tmc.login")
    expect(ids).not.toContain("tmc.showLogin")
    expect(ids).toContain("tmc.showMoocLogin")
  })

  test("the login command runs the courses.mooc.fi device flow", async function () {
    const login = vi.spyOn(commands, "login").mockResolvedValue("loggedIn")
    const { handlers, actionContext } = registerAndCollect()

    await handlers.get("tmc.showMoocLogin")?.()

    expect(login).toHaveBeenCalledExactlyOnceWith(actionContext, { isAddingCourse: false })
  })

  test("the login command goes on to adding a course only when code asks it to", async function () {
    const login = vi.spyOn(commands, "login").mockResolvedValue("loggedIn")
    const { handlers, actionContext } = registerAndCollect()
    const row = Object.create(ExerciseTreeItem.prototype) as ExerciseTreeItem

    await handlers.get("tmc.showMoocLogin")?.({ isAddingCourse: true })
    await handlers.get("tmc.showMoocLogin")?.(row)

    expect(login.mock.calls).toEqual([
      [actionContext, { isAddingCourse: true }],
      [actionContext, { isAddingCourse: false }],
    ])
  })

  test.each(["tmc.showAddCourse", "tmc.addNewCourse"])(
    "%s opens the add-course screen in the main panel",
    async function (commandId) {
      const renderMain = vi.spyOn(TmcPanel, "renderMain").mockReturnValue(undefined)
      const { handlers, context, actionContext } = registerAndCollect()

      await handlers.get(commandId)?.()

      expect(renderMain).toHaveBeenCalledExactlyOnceWith(context, actionContext, {
        id: expect.any(Number),
        type: "AddCourse",
      })
    },
  )

  test("the palette names its Add Course, and every button opens the screen", function () {
    const { menus, viewsWelcome = [], walkthroughs = [] } = packageJson().contributes
    const menuCommands = Object.entries(menus).flatMap(([menu, entries]) =>
      entries.flatMap((entry) => (entry.command ? [{ menu, entry }] : [])),
    )
    const links = [
      ...viewsWelcome.map((entry) => entry.contents),
      ...walkthroughs.flatMap((walkthrough) => walkthrough.steps.map((step) => step.description)),
    ].flatMap((markdown) => linkedCommands(markdown))

    expect(
      menuCommands
        .filter(({ entry }) => entry.command === "tmc.addNewCourse")
        .map(({ menu, entry }) => [menu, entry.when !== "false"]),
    ).toEqual([["commandPalette", true]])
    expect(links).not.toContain("tmc.addNewCourse")
    expect(links.filter((command) => command === "tmc.showAddCourse")).toHaveLength(2)
    expect(
      menuCommands
        .filter(({ entry }) => entry.command === "tmc.showAddCourse")
        .map(({ menu, entry }) => [menu, entry.when === "false"]),
    ).toEqual([
      ["commandPalette", true],
      ["view/title", false],
    ])
  })

  // VS Code discards a rejected handler promise, so a command that throws would
  // otherwise leave the user staring at an unchanged screen.
  test("a failing command reports under its title instead of rejecting", async function () {
    // The mock module has no `extensions` namespace at all.
    const vscodeModule: object = vscode
    Object.defineProperty(vscodeModule, "extensions", {
      value: { getExtension: () => ({ packageJSON: packageJson() }) },
      configurable: true,
    })
    vi.spyOn(commands, "login").mockRejectedValue(new Error("the CLI could not start"))
    const { handlers, actionContext } = registerAndCollect()

    await expect(handlers.get("tmc.showMoocLogin")?.()).resolves.toBeUndefined()

    expect(vi.mocked(actionContext.dialog.reportError)).toHaveBeenCalledWith(
      "Failed to run Log In.",
      expect.objectContaining({ message: "the CLI could not start" }),
    )
  })

  // Without a reachable palette entry a user with no credentials has no way in
  // besides the tree view.
  test("the login command is reachable from the palette while logged out", function () {
    const entry = commandPalette().find((x) => x.command === "tmc.showMoocLogin")
    expect(whenTerms(entry?.when)).toContain("test-my-code:LoggedIn == false")
  })

  // A menu, keybinding or welcome-view link naming an undeclared command gives
  // the user an entry that resolves to "command not found" when they pick it.
  test("every command a contribution points at is declared", function () {
    const {
      menus,
      keybindings = [],
      viewsWelcome = [],
      walkthroughs = [],
    } = packageJson().contributes
    const steps = walkthroughs.flatMap((x) => x.steps)
    const referenced = [
      ...Object.values(menus).flatMap((entries) => entries.flatMap((x) => x.command ?? [])),
      ...keybindings.map((x) => x.command),
      ...viewsWelcome.flatMap((x) => linkedCommands(x.contents)),
      ...steps.flatMap((x) => linkedCommands(x.description)),
      ...steps.flatMap((x) =>
        (x.completionEvents ?? []).flatMap((event) => /^onCommand:(.+)$/.exec(event)?.[1] ?? []),
      ),
    ].filter((command) => !command.startsWith("workbench."))
    const declared = new Set(declaredCommands())
    expect([...new Set(referenced)].filter((x) => !declared.has(x))).toEqual([])
  })

  // `onCommand` misses a step done from a notification button or the Testing view.
  test("the run and submit steps also complete on the milestones the extension sets", function () {
    const { walkthroughs = [] } = packageJson().contributes
    const steps = walkthroughs.flatMap((x) => x.steps)
    for (const [id, milestone] of [
      ["runTests", "test-my-code:HasRunTests"],
      ["submit", "test-my-code:HasSubmitted"],
    ] satisfies [string, WalkthroughMilestone][]) {
      const events = steps.find((x) => x.id === id)?.completionEvents ?? []
      expect(events).toContain(`onContext:${milestone}`)
      expect(events).toContain(`onContext:${milestone} && test-my-code:WalkthroughActive`)
    }
  })

  test("every submenu a menu points at is declared", function () {
    const { menus, submenus = [] } = packageJson().contributes
    const declared = new Set(submenus.map((x) => x.id))
    const referenced = Object.values(menus).flatMap((entries) =>
      entries.flatMap((x) => x.submenu ?? []),
    )
    expect(referenced.filter((x) => !declared.has(x))).toEqual([])
  })

  // Welcome content shows only while the view is empty, so each state needs its own entry,
  // and two entries true at once stack their buttons.
  test("the Courses view has exactly one welcome for each startup and login state", function () {
    const { viewsWelcome = [] } = packageJson().contributes
    const states = [
      { Initialized: false, Degraded: false, LoggedIn: false, CheckingLogin: true },
      { Initialized: false, Degraded: true, LoggedIn: false, CheckingLogin: false },
      { Initialized: true, Degraded: false, LoggedIn: false, CheckingLogin: true },
      { Initialized: true, Degraded: false, LoggedIn: false, CheckingLogin: false },
      { Initialized: true, Degraded: false, LoggedIn: true, CheckingLogin: false },
    ]
    for (const state of states) {
      const shown = viewsWelcome.filter((entry) =>
        whenTerms(entry.when).every((term) => {
          const negated = term.startsWith("!")
          const key = term.replace(/^!?test-my-code:/, "") as keyof typeof state
          return state[key] !== negated
        }),
      )
      expect(shown, JSON.stringify(state)).toHaveLength(1)
    }
  })

  // An action that shows on every file answers most clicks with "not part of a course
  // exercise".
  test("editor title actions show only on an exercise's files", function () {
    const entries = packageJson().contributes.menus["editor/title"] ?? []
    expect(entries.length).toBeGreaterThan(0)
    for (const entry of entries) {
      expect(whenTerms(entry.when)).toContain("test-my-code:ActiveEditorIsExercise")
    }
  })

  // The exercise status bar item's quick pick is the editor's route to the other actions.
  test("the editor title offers only Run Tests and Submit", function () {
    const entries = packageJson().contributes.menus["editor/title"] ?? []
    expect(entries.map((entry) => entry.command ?? entry.submenu)).toEqual([
      "tmc.testExercise",
      "tmc.submitExercise",
    ])
  })

  // A file icon ignores the theme and high contrast; a codicon follows both.
  test("every command icon is a codicon", function () {
    const icons = declaredCommandIcons()
    expect(
      icons.filter((icon) => typeof icon !== "string" || !/^\$\([\w-]+\)$/.test(icon)),
    ).toEqual([])
  })

  // A `when` naming a key nothing ever sets is never true, so the entry it
  // gates silently disappears from the UI instead of failing anywhere.
  test("the palette offers Refresh Courses and Download All Exercises to a logged-in user", function () {
    for (const command of ["tmcTreeView.refreshCourses", "tmc.downloadAllExercises"]) {
      expect(commandPalette().find((x) => x.command === command)?.when).toBe(
        "test-my-code:Initialized && test-my-code:LoggedIn",
      )
    }
  })

  test("the palette offers the commands that pick an added course only once one is added", function () {
    for (const command of [
      "tmc.courseDetails",
      "tmc.removeCourse",
      "tmc.closeCompletedExercises",
    ]) {
      expect(commandPalette().find((x) => x.command === command)?.when).toBe(
        "test-my-code:Initialized && test-my-code:HasCourses",
      )
    }
  })

  test("every context key the manifest gates on is one the extension sets", function () {
    const sourceRoot = path.join(__dirname, "..", "..")
    const settable = new Set(
      fs
        .readdirSync(sourceRoot, { recursive: true, encoding: "utf8" })
        .filter((file) => file.endsWith(".ts") && !file.startsWith("test"))
        .flatMap((file) => [
          ...fs.readFileSync(path.join(sourceRoot, file), "utf8").matchAll(/"(test-my-code:\w+)"/g),
        ])
        .flatMap((match) => match[1] ?? []),
    )
    const {
      menus,
      keybindings = [],
      viewsWelcome = [],
      walkthroughs = [],
    } = packageJson().contributes
    const gated = [...Object.values(menus).flat(), ...keybindings, ...viewsWelcome]
    const referenced = new Set([
      ...gated.flatMap((x) => [...(x.when ?? "").matchAll(/test-my-code:\w+/g)].map((m) => m[0])),
      ...walkthroughs
        .flatMap((x) => x.steps)
        .flatMap((x) => x.completionEvents ?? [])
        .flatMap((event) => /^onContext:(test-my-code:\w+)$/.exec(event)?.[1] ?? []),
    ])
    expect([...referenced].filter((key) => !settable.has(key)).toSorted()).toEqual([])
  })

  // The palette is the one entry point with no file behind it, so a gate the
  // file menus enforce has to be spelled out there or the command runs without it.
  test("a palette entry carries every gate its resource menus carry", function () {
    const { menus } = packageJson().contributes
    const missing: string[] = []
    for (const entry of commandPalette()) {
      const palette = whenTerms(entry.when)
      for (const menu of resourceMenus) {
        const menuEntry = (menus[menu] ?? []).find((x) => x.command === entry.command)
        if (!menuEntry) {
          continue
        }
        for (const term of whenTerms(menuEntry.when)) {
          if (!term.startsWith("resourceScheme") && !palette.includes(term)) {
            missing.push(`${entry.command}: ${menu} requires ${term}`)
          }
        }
      }
    }
    expect(missing).toEqual([])
  })
})

suite("walkthrough", function () {
  test("is the single walkthrough, and every step has media that exists", function () {
    const walkthroughs = packageJson().contributes.walkthroughs ?? []
    expect(walkthroughs).toHaveLength(1)
    const root = path.join(__dirname, "..", "..", "..")
    const missing = (walkthroughs[0]?.steps ?? [])
      .map((step) => step.media.markdown ?? step.media.svg ?? step.media.image ?? step.id)
      .filter((media) => !fs.existsSync(path.join(root, media)))
    expect(missing).toEqual([])
  })

  // VS Code skips an `onContext` event that already holds when it registers the walkthrough.
  test("every context-completed step also completes once the walkthrough is shown", function () {
    const steps = packageJson().contributes.walkthroughs?.[0]?.steps ?? []
    const unpaired = steps.filter((step) => {
      const events = step.completionEvents ?? []
      const contexts = events
        .filter((event) => event.startsWith("onContext:"))
        .filter((event) => !event.endsWith(" && test-my-code:WalkthroughActive"))
      return contexts.some(
        (event) => !events.includes(`${event} && test-my-code:WalkthroughActive`),
      )
    })
    expect(unpaired.map((step) => step.id)).toEqual([])
  })

  // A step without a way to act on it is a paragraph, not a step.
  test("every step offers a button", function () {
    const steps = packageJson().contributes.walkthroughs?.[0]?.steps ?? []
    const withoutButton = steps.filter((step) => !/^\[[^\]]+\]\([^)]+\)$/m.test(step.description))
    expect(withoutButton.map((x) => x.id)).toEqual([])
  })

  // Entering an empty course workspace is not having downloaded anything.
  test("the download step completes on exercises on disk in a course workspace", function () {
    const step = packageJson().contributes.walkthroughs?.[0]?.steps.find(
      (x) => x.id === "openExercises",
    )
    expect(step?.completionEvents).toEqual([
      "onContext:test-my-code:WorkspaceActive && test-my-code:HasDownloadedExercises",
      "onContext:test-my-code:WorkspaceActive && test-my-code:HasDownloadedExercises && test-my-code:WalkthroughActive",
    ])
  })

  // A step's button passes no arguments, and the walkthrough tab is no exercise file: without
  // them these ask through a quick pick or fail.
  test("no step's button runs a command that needs a course or exercise", function () {
    const steps = packageJson().contributes.walkthroughs?.[0]?.steps ?? []
    const linked = steps.flatMap((step) => linkedCommands(step.description))
    for (const command of [
      "tmc.downloadAllExercises",
      "tmc.openCourseWorkspace",
      "tmc.testExercise",
      "tmc.submitExercise",
    ]) {
      expect(linked).not.toContain(command)
    }
  })

  test("the exercise steps open the course's page and then the exercise to continue with", function () {
    const steps = packageJson().contributes.walkthroughs?.[0]?.steps ?? []
    const buttonsOf = (id: string): string | undefined =>
      steps
        .find((step) => step.id === id)
        ?.description.split("\n")
        .slice(1)
        .join("\n")
    expect(buttonsOf("openExercises")).toBe("[Open Course Home](command:tmc.courseDetails)")
    for (const id of ["runTests", "submit"]) {
      expect(buttonsOf(id)).toBe("[Continue with an Exercise](command:tmc.openNextExercise)")
    }
  })

  // The walkthrough is the onboarding a new user sees, so the privacy notice has to be in it.
  test("a step carries the data-collection notice", function () {
    const root = path.join(__dirname, "..", "..", "..")
    const media = (packageJson().contributes.walkthroughs?.[0]?.steps ?? []).flatMap(
      (step) => step.media.markdown ?? [],
    )
    const texts = media.map((file) => fs.readFileSync(path.join(root, file), "utf8"))
    expect(texts.some((text) => text.includes("What the extension sends"))).toBe(true)
  })

  test("the step that opens a course workspace says to trust it and each new exercise", function () {
    const root = path.join(__dirname, "..", "..", "..")
    const step = packageJson().contributes.walkthroughs?.[0]?.steps.find(
      (x) => x.id === "openExercises",
    )
    const text = fs.readFileSync(path.join(root, step?.media.markdown ?? ""), "utf8")
    expect(text).toMatch(/\*\*Trust Workspace & Continue\*\*/)
    expect(text).toMatch(/exercise you download.*\*\*Yes\*\*/s)
    expect(text).not.toMatch(/covers all your courses/)
  })

  // VS Code opens no walkthrough of a newly installed extension itself, so the extension's own
  // first activation has to, without waiting for the student to find its view.
  test("a fresh install activates the extension, which opens the walkthrough", function () {
    const manifest = packageJson() as unknown as { activationEvents: string[] }
    expect(manifest.activationEvents).toContain("onStartupFinished")
  })

  test("the submit step does not promise unlimited tries", function () {
    const root = path.join(__dirname, "..", "..", "..")
    const step = packageJson().contributes.walkthroughs?.[0]?.steps.find((x) => x.id === "submit")
    const text = fs.readFileSync(path.join(root, step?.media.markdown ?? ""), "utf8")
    expect(text).not.toMatch(/as many times as you like/)
    expect(text).toMatch(/limits how many tries/)
  })
})

suite("registered command handlers", function () {
  test("tmc.settings opens the extension's settings page", async function () {
    const executeCommand = vi.spyOn(vscode.commands, "executeCommand").mockResolvedValue(undefined)
    const { handlers } = registerAndCollect()

    await handlers.get("tmc.settings")?.()

    expect(executeCommand).toHaveBeenCalledWith(
      "workbench.action.openSettings",
      "@ext:moocfi.test-my-code",
    )
  })

  test("tmc.trustCourseWorkspace asks through VS Code's trust modal", async function () {
    const fetchTasks = vi.spyOn(vscode.tasks, "fetchTasks").mockResolvedValue([])
    const { handlers } = registerAndCollect()

    await handlers.get("tmc.trustCourseWorkspace")?.()

    expect(fetchTasks).toHaveBeenCalledOnce()
  })

  test("tmc.logs shows the output channel", async function () {
    const show = vi.spyOn(Logger, "show").mockImplementation(() => {})
    const { handlers } = registerAndCollect()

    await handlers.get("tmc.logs")?.()

    expect(show).toHaveBeenCalledOnce()
  })

  test("tmc.debug shows the output as it is, then opens its log file", async function () {
    const executeCommand = vi.spyOn(vscode.commands, "executeCommand").mockResolvedValue(undefined)
    const show = vi.spyOn(Logger, "show").mockImplementation(() => {})
    const initialOutput = Logger.output
    Logger.output = {} as vscode.OutputChannel
    const { handlers } = registerAndCollect()

    try {
      await handlers.get("tmc.debug")?.()
    } finally {
      Logger.output = initialOutput
    }

    expect(show).toHaveBeenCalledOnce()
    expect(executeCommand.mock.calls).toEqual([["workbench.action.openActiveLogOutputFile"]])
  })

  test("tmc.debug opens no log file while nothing is logged", async function () {
    const executeCommand = vi.spyOn(vscode.commands, "executeCommand").mockResolvedValue(undefined)
    const show = vi.spyOn(Logger, "show").mockImplementation(() => {})
    const initialOutput = Logger.output
    Logger.output = undefined
    const { handlers } = registerAndCollect()

    try {
      await handlers.get("tmc.debug")?.()
    } finally {
      Logger.output = initialOutput
    }

    expect(show).toHaveBeenCalledOnce()
    expect(executeCommand).not.toHaveBeenCalled()
  })

  test("tmc.viewInitializationErrorHelp opens the recovery panel even when degraded", async function () {
    const renderMain = vi.spyOn(TmcPanel, "renderMain").mockReturnValue(undefined)
    const { handlers, context, actionContext } = registerAndCollect(createDegradedContext())

    await handlers.get("tmc.viewInitializationErrorHelp")?.()

    expect(renderMain).toHaveBeenCalledWith(
      context,
      actionContext,
      expect.objectContaining({
        type: "ErrorHelp",
        topic: expect.objectContaining({ kind: "startup" }),
      }),
    )
  })

  test("tmc.showErrorDetails opens the failure it names beside, focused", async function () {
    const renderBeside = vi.spyOn(TmcPanel, "renderBeside").mockReturnValue(undefined)
    const { handlers, context, actionContext } = registerAndCollect(createDegradedContext())
    const detailsId = errorDetails.record("Failed to download.", new Error("reset"))

    await handlers.get("tmc.showErrorDetails")?.(detailsId)

    expect(renderBeside).toHaveBeenCalledWith(
      context,
      actionContext,
      expect.objectContaining({
        type: "ErrorHelp",
        topic: {
          kind: "operation",
          detailsId,
          details: expect.objectContaining({ summary: "Failed to download." }),
        },
      }),
      undefined,
    )
  })

  // `tmcTreeView.refreshCourses`'s wiring is tested against `refreshCourses` directly, in
  // `test/commands/refreshEverything.test.ts`; the command-set test above pins the id.

  test.each([
    ["tmc.changeTmcDataPath", "changeTmcDataPath"],
    ["tmc.logout", "logout"],
    ["tmc.switchWorkspace", "switchWorkspace"],
  ] as const)(
    "%s delegates to commands.%s with the ready context",
    async function (commandId, delegateName) {
      const delegate = vi.spyOn(commands, delegateName).mockResolvedValue(undefined)
      const { handlers, actionContext } = registerAndCollect()

      await handlers.get(commandId)?.()

      expect(delegate).toHaveBeenCalledWith(actionContext)
    },
  )

  // The Courses view hands its commands the item they ran on; code hands them a course id.
  test.each([
    ["tmc.downloadNewExercises", "downloadNewExercises"],
    ["tmc.openCourseWorkspace", "openCourseWorkspace"],
    ["tmc.removeCourse", "removeCourse"],
  ] as const)(
    "%s passes commands.%s the course, from an id, a Courses view item or neither",
    async function (commandId, delegateName) {
      const delegate = vi.spyOn(commands, delegateName).mockResolvedValue(undefined)
      const { handlers, actionContext } = registerAndCollect()
      const courseId = idOfMoocCourse("course-uuid")
      const item = Object.assign(Object.create(CourseTreeItem.prototype) as CourseTreeItem, {
        courseId,
      })

      await handlers.get(commandId)?.(courseId)
      await handlers.get(commandId)?.(item)
      await handlers.get(commandId)?.()

      expect(delegate.mock.calls).toEqual([
        [actionContext, courseId],
        [actionContext, courseId],
        [actionContext, undefined],
      ])
    },
  )

  test.each([
    ["tmc.cleanExercise", "cleanExercise"],
    ["tmc.closeExercise", "closeExercise"],
    ["tmc.downloadOldSubmission", "downloadOldSubmission"],
    ["tmc.pasteExercise", "pasteExercise"],
    ["tmc.resetExercise", "resetExercise"],
  ] as const)(
    "%s delegates to commands.%s with the ready context and the clicked resource",
    async function (commandId, delegateName) {
      const delegate = vi.spyOn(commands, delegateName).mockResolvedValue(undefined)
      const { handlers, actionContext } = registerAndCollect()
      const resource = vscode.Uri.file("/course/exercise")

      await handlers.get(commandId)?.(resource)

      expect(delegate).toHaveBeenCalledWith(actionContext, resource)
    },
  )

  test.each([
    ["tmc.cleanExercise", "cleanExercise"],
    ["tmc.downloadOldSubmission", "downloadOldSubmission"],
    ["tmc.pasteExercise", "pasteExercise"],
    ["tmc.resetExercise", "resetExercise"],
  ] as const)(
    "%s run on a Courses view exercise passes commands.%s the exercise's folder",
    async function (commandId, delegateName) {
      const delegate = vi.spyOn(commands, delegateName).mockResolvedValue(undefined)
      const { handlers, actionContext } = registerAndCollect()
      const exerciseUri = vscode.Uri.file("/course/exercise")
      const item = Object.assign(Object.create(ExerciseTreeItem.prototype) as ExerciseTreeItem, {
        exerciseUri,
      })

      await handlers.get(commandId)?.(item)

      expect(delegate).toHaveBeenCalledWith(actionContext, exerciseUri)
    },
  )

  // VS Code passes a `canSelectMany` view's commands the clicked row and the selection.
  test.each([
    ["tmc.downloadExercises", "downloadExercises"],
    ["tmc.openExercises", "openExercises"],
    ["tmc.closeExercises", "closeExercises"],
  ] as const)(
    "%s acts on the selection the clicked row is part of",
    async function (commandId, delegateName) {
      const delegate = vi.spyOn(treeCommands, delegateName).mockResolvedValue(undefined)
      const { handlers, actionContext } = registerAndCollect()
      const clicked = Object.create(ExerciseTreeItem.prototype) as ExerciseTreeItem
      const other = Object.create(ExerciseTreeItem.prototype) as ExerciseTreeItem

      await handlers.get(commandId)?.(clicked, [clicked, other])
      await handlers.get(commandId)?.(clicked, [other])

      expect(delegate.mock.calls).toEqual([
        [actionContext, [clicked, other]],
        [actionContext, [clicked]],
      ])
    },
  )

  test("tmc.closeCompletedExercises closes the course it ran on, or the one picked", async function () {
    const closeCompleted = vi
      .spyOn(treeCommands, "closeCompletedExercises")
      .mockResolvedValue(undefined)
    const picked = idOfTmcCourse(3)
    vi.spyOn(commands, "pickCourse").mockResolvedValue(picked)
    const { handlers, actionContext } = registerAndCollect()
    const courseId = idOfTmcCourse(7)
    const item = Object.assign(Object.create(CourseTreeItem.prototype) as CourseTreeItem, {
      courseId,
    })

    await handlers.get("tmc.closeCompletedExercises")?.(item)
    await handlers.get("tmc.closeCompletedExercises")?.()

    expect(closeCompleted.mock.calls).toEqual([
      [actionContext, courseId],
      [actionContext, picked],
    ])
  })

  test("tmc.submitExercise delegates to commands.submitExercise", async function () {
    const submitExercise = vi
      .spyOn(commands, "submitExercise")
      .mockResolvedValue(Ok({ warnings: [] }))
    const { handlers, actionContext } = registerAndCollect()
    const resource = vscode.Uri.file("/course/exercise")

    await handlers.get("tmc.submitExercise")?.(resource)

    expect(submitExercise).toHaveBeenCalledWith(
      actionContext,
      resource,
      expect.any(ExerciseTestController),
    )
  })

  test("tmc.testExercise runs through the activation's test controller", async function () {
    const testExercise = vi.spyOn(commands, "testExercise").mockResolvedValue(undefined)
    const { handlers, actionContext } = registerAndCollect()
    const resource = vscode.Uri.file("/course/exercise")
    const item = Object.assign(Object.create(ExerciseTreeItem.prototype) as ExerciseTreeItem, {
      exerciseUri: resource,
    })

    await handlers.get("tmc.testExercise")?.(resource)
    await handlers.get("tmc.testExercise")?.(item)

    const controller = expect.any(ExerciseTestController)
    expect(testExercise.mock.calls).toEqual([
      [actionContext, controller, resource],
      [actionContext, controller, resource],
    ])
  })

  test.each([
    [undefined, undefined, undefined],
    ["silent" as const, undefined, undefined],
    ["silent" as const, true, idOfTmcCourse(1)],
  ])(
    "tmc.updateExercises passes the mode %s, requested %s and course home %o through",
    async function (mode, isRequested, courseHome) {
      const updateExercises = vi.spyOn(commands, "updateExercises").mockResolvedValue(undefined)
      const { handlers, actionContext } = registerAndCollect()

      await handlers.get("tmc.updateExercises")?.(mode, isRequested, courseHome)

      expect(updateExercises).toHaveBeenCalledWith(actionContext, mode, isRequested, courseHome)
    },
  )

  test("tmc.wipe delegates to commands.wipe with the ready context and the extension context", async function () {
    const wipe = vi.spyOn(commands, "wipe").mockResolvedValue(undefined)
    const { handlers, context, actionContext } = registerAndCollect()

    await handlers.get("tmc.wipe")?.()

    expect(wipe).toHaveBeenCalledWith(actionContext, context)
  })

  test("tmc.myCourses focuses the Courses view, which lists several courses to pick from", async function () {
    const executeCommand = vi.spyOn(vscode.commands, "executeCommand").mockResolvedValue(undefined)
    const renderMain = vi.spyOn(TmcPanel, "renderMain").mockReturnValue(undefined)
    const { handlers } = registerAndCollect(
      contextWithCourses([tmcLocalCourse({ id: 1 }), tmcLocalCourse({ id: 2 })]),
    )

    await handlers.get("tmc.myCourses")?.()

    expect(executeCommand).toHaveBeenCalledWith("tmcView.focus")
    expect(renderMain).not.toHaveBeenCalled()
  })

  test("tmc.myCourses opens the course home of the only course", async function () {
    vi.spyOn(vscode.commands, "executeCommand").mockResolvedValue(undefined)
    const renderMain = vi.spyOn(TmcPanel, "renderMain").mockReturnValue(undefined)
    const { handlers } = registerAndCollect(contextWithCourses([tmcLocalCourse({ id: 7 })]))

    await handlers.get("tmc.myCourses")?.()

    expect(renderMain).toHaveBeenCalledWith(
      expect.anything(),
      expect.anything(),
      expect.objectContaining({ type: "CourseDetails", courseId: idOfTmcCourse(7) }),
    )
  })

  test("tmc.revealInCoursesView reveals the exercise it ran on, else says it is not listed", async function () {
    const { handlers, actionContext } = registerAndCollect()
    if (!isReady(actionContext)) {
      throw new Error("expected a ready context")
    }
    const revealExercise = vi.mocked(actionContext.coursesTree.revealExercise)
    const uri = vscode.Uri.file("/exercises/part01-01_hello/src/hello.py")

    revealExercise.mockResolvedValue(true)
    await handlers.get("tmc.revealInCoursesView")?.(uri)
    expect(revealExercise).toHaveBeenCalledWith(uri)
    expect(actionContext.dialog.notification).not.toHaveBeenCalled()

    revealExercise.mockResolvedValue(false)
    await handlers.get("tmc.revealInCoursesView")?.(uri)
    expect(actionContext.dialog.notification).toHaveBeenCalledWith(
      "This exercise is not in the Courses view.",
    )
  })

  test("tmc.showWelcome opens the walkthrough package.json contributes, on the next step", async function () {
    const executeCommand = vi.spyOn(vscode.commands, "executeCommand").mockResolvedValue(undefined)
    const renderMain = vi.spyOn(TmcPanel, "renderMain").mockReturnValue(undefined)
    const { handlers } = registerAndCollect(
      createMockActionContext({
        loggedIn: true,
        startup: {
          userData: { getCourses: () => [tmcLocalCourse()] } as unknown as UserData,
          workspaceManager: { getExercises: () => [] } as unknown as WorkspaceManager,
        },
      }),
    )
    const [walkthrough] = packageJson().contributes.walkthroughs ?? []

    await handlers.get("tmc.showWelcome")?.()

    const opened = executeCommand.mock.calls.find(
      ([command]) => command === "workbench.action.openWalkthrough",
    )
    expect(opened?.[1]).toEqual({
      category: `${EXTENSION_ID}#${walkthrough?.id}`,
      step: "openExercises",
    })
    expect(walkthrough?.steps.map((step) => step.id)).toContain("openExercises")
    expect(renderMain).not.toHaveBeenCalled()
  })

  test("tmc.courseDetails opens the given course without asking to pick one", async function () {
    const pickCourse = vi.spyOn(commands, "pickCourse").mockResolvedValue(undefined)
    const renderMain = vi.spyOn(TmcPanel, "renderMain").mockReturnValue(undefined)
    const { handlers, context, actionContext } = registerAndCollect()
    const courseId = idOfTmcCourse(7)

    await handlers.get("tmc.courseDetails")?.(courseId)

    expect(pickCourse).not.toHaveBeenCalled()
    expect(renderMain).toHaveBeenCalledWith(
      context,
      actionContext,
      expect.objectContaining({ type: "CourseDetails", courseId }),
    )
  })

  test("tmc.courseDetails from a course's row also expands the row", async function () {
    vi.spyOn(TmcPanel, "renderMain").mockReturnValue(undefined)
    const { handlers, actionContext } = registerAndCollect()
    const row = Object.assign(Object.create(CourseTreeItem.prototype) as CourseTreeItem, {
      courseId: idOfTmcCourse(7),
    })

    await handlers.get("tmc.courseDetails")?.(row)

    expect(actionContext.coursesTree.expandCourse).toHaveBeenCalledWith(idOfTmcCourse(7))
  })

  test("tmc.courseDetails asks the user to pick a course when none is given", async function () {
    const courseId = idOfMoocCourse("course-uuid")
    vi.spyOn(commands, "pickCourse").mockResolvedValue(courseId)
    const renderMain = vi.spyOn(TmcPanel, "renderMain").mockReturnValue(undefined)
    const { handlers, context, actionContext } = registerAndCollect()

    await handlers.get("tmc.courseDetails")?.(undefined)

    expect(renderMain).toHaveBeenCalledWith(
      context,
      actionContext,
      expect.objectContaining({ type: "CourseDetails", courseId }),
    )
  })

  test("tmc.courseDetails opens nothing when the pick is dismissed", async function () {
    vi.spyOn(commands, "pickCourse").mockResolvedValue(undefined)
    const renderMain = vi.spyOn(TmcPanel, "renderMain").mockReturnValue(undefined)
    const { handlers } = registerAndCollect()

    await handlers.get("tmc.courseDetails")?.(undefined)

    expect(renderMain).not.toHaveBeenCalled()
  })

  test("tmc.openTMCExercisesFolder reveals the projects directory", async function () {
    const executeCommand = vi.spyOn(vscode.commands, "executeCommand").mockResolvedValue(undefined)
    const { handlers } = registerAndCollect(
      createMockActionContext({
        startup: { resources: { projectsDirectory: "/tmp/tmcdata/projects" } as Resources },
      }),
    )

    await handlers.get("tmc.openTMCExercisesFolder")?.()

    expect(executeCommand).toHaveBeenCalledWith(
      "revealFileInOS",
      vscode.Uri.file("/tmp/tmcdata/projects"),
    )
  })

  test("tmc.openTMCExercisesFolder says why it opens nothing without a known projects directory", async function () {
    const executeCommand = vi.spyOn(vscode.commands, "executeCommand").mockResolvedValue(undefined)
    const actionContext = createMockActionContext({
      startup: { resources: { projectsDirectory: undefined } as Resources },
    })
    const { handlers } = registerAndCollect(actionContext)

    await handlers.get("tmc.openTMCExercisesFolder")?.()

    expect(executeCommand).not.toHaveBeenCalled()
    expect(actionContext.dialog.errorNotification).toHaveBeenCalledWith(
      "Opening the exercises folder is unavailable: the TestMyCode tools did not report where the exercises folder is.",
      expect.any(Error),
    )
  })
})

// VS Code's own Windows/Linux defaults, transcribed. An extension binding of
// equal specificity outranks a default, so any key claimed from here is
// shadowed wherever the binding's `when` holds.
const vsCodeDefaultKeys: Record<string, string> = {
  "ctrl+shift+a": "editor.action.blockComment",
  "ctrl+shift+b": "workbench.action.tasks.build",
  "ctrl+shift+c": "workbench.action.terminal.openNativeConsole",
  "ctrl+shift+d": "workbench.view.debug",
  "ctrl+shift+e": "workbench.view.explorer",
  "ctrl+shift+f": "workbench.view.search",
  "ctrl+shift+g": "workbench.view.scm",
  "ctrl+shift+h": "editor.action.startFindReplaceAction",
  "ctrl+shift+i": "editor.action.formatDocument",
  "ctrl+shift+k": "editor.action.deleteLines",
  "ctrl+shift+l": "editor.action.selectHighlights",
  "ctrl+shift+m": "workbench.actions.view.problems",
  "ctrl+shift+n": "workbench.action.newWindow",
  "ctrl+shift+o": "workbench.action.gotoSymbol",
  "ctrl+shift+p": "workbench.action.showCommands",
  "ctrl+shift+s": "workbench.action.files.saveAs",
  "ctrl+shift+t": "workbench.action.reopenClosedEditor",
  "ctrl+shift+u": "workbench.action.output.toggleOutput",
  "ctrl+shift+v": "markdown.showPreview",
  "ctrl+shift+w": "workbench.action.closeWindow",
  "ctrl+shift+x": "workbench.view.extensions",
  "ctrl+shift+y": "workbench.debug.action.toggleRepl",
  "ctrl+shift+z": "redo",
}

// Neither constant is read from the manifest at runtime: the id is what VS Code
// resolves the extension by, and the version is what both backends receive as
// `--client-version`, so a manifest edit that leaves them behind is silent.
suite("extension identity", function () {
  test("EXTENSION_ID is the manifest's publisher and name", function () {
    const { publisher, name } = packageJson()
    expect(EXTENSION_ID).toBe(`${publisher}.${name}`)
  })

  test("EXTENSION_VERSION is the manifest's version", function () {
    expect(EXTENSION_VERSION).toBe(packageJson().version)
  })
})

suite("keybindings", function () {
  // A binding outranks whatever VS Code, the desktop or an input method has on the same chord, so
  // each addition must be reviewed here.
  test("claims exactly the reviewed keys", function () {
    expect(packageJson().contributes.keybindings ?? []).toEqual([])
  })

  test("shadows no VS Code default", function () {
    const shadowed = (packageJson().contributes.keybindings ?? [])
      .map((x) => x.key)
      .filter((key) => key in vsCodeDefaultKeys)
    expect(shadowed).toEqual([])
  })
})
