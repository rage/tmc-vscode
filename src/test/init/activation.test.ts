import * as path from "path"

import * as fs from "fs-extra"
import * as tmp from "tmp"
import { Err, Ok } from "ts-results"
import { vi } from "vitest"
import * as vscode from "vscode"

import type { BackendKind } from "../../../shared/lib"
import { CourseWorkspaceSwitches } from "../../api/courseWorkspaceSwitches"
import {
  DEFERRED_AUTH_CHECK_DELAY,
  EXERCISE_CHECK_INTERVAL,
  EXTENSION_VERSION,
  FIRST_AUTH_RETRY_DELAY,
  FOCUS_REFRESH_INTERVAL,
  STARTUP_AUTH_CHECK_TIMEOUT,
  STARTUP_AUTH_CHECK_WAIT,
  workspaceFileName,
} from "../../config/constants"
import { CorruptStoredDataError, StoredDataMigrationError, TimeoutError } from "../../errors"
import { activate } from "../../extension"
import { manifestCommandsOf } from "../../init/commandTable"
import { Logger, LogLevel } from "../../utilities"
import { WALKTHROUGH } from "../../window/walkthrough"
import { createMockMemento } from "../mocks/vscode"
import { manifest } from "../support/commandTable"

const recorded = vi.hoisted(() => ({
  /** Whether activation handed the Courses view its courses. */
  isCourseViewFilled: false,
  /** The last value activation gave each context key it set. */
  contextKeys: new Map<string, unknown>(),
  registeredCommandIds: [] as string[],
  /** The handler each command id was last registered with. */
  commandHandlers: new Map<string, (...args: unknown[]) => unknown>(),
  /** The data providers of the tree views created with `createTreeView`. */
  treeDataProviders: [] as vscode.TreeDataProvider<unknown>[],
  webviewViewProviders: [] as vscode.WebviewViewProvider[],
  /** A snapshot of `registeredCommandIds`, taken when the CLI download step starts. */
  commandsRegisteredBeforeCliDownload: undefined as string[] | undefined,
  treeLoggedIn: [] as boolean[],
  panelTypes: [] as string[],
  /** How many times activation registered the panel serializer. */
  serializerRegistrations: 0,
  addCourseReloads: 0,
  uiDisposals: 0,
  windowStateListeners: [] as ((state: { focused: boolean }) => void)[],
}))

/** The stubbed CLI's answers, and what activation asked of it. */
const langsStub = vi.hoisted(() => ({
  authenticated: false,
  authChecks: 0,
  killAllProcessesCalls: 0,
  settingsWritten: [] as [string, unknown][],
  /** What activation subscribed to, so a test can fire an event at it. */
  handlers: new Map<string, (payload: never) => void>(),
  /** When set, both `getSession` and `listSettings` fail with this same error. */
  sharedFailure: undefined as Error | undefined,
  /** When set, only `getSession` fails, with this error. */
  authFailure: undefined as Error | undefined,
  /** When set, `getSession` answers only once this settles. */
  authAnswered: undefined as Promise<void> | undefined,
  /** The timeout each `getSession` call was given. */
  authTimeouts: [] as (number | undefined)[],
}))

/** The writer activation hands `WorkspaceManager`, so a test can drive it. */
const workspaceManagerStub = vi.hoisted(() => ({
  persistClosedExercises: undefined as
    | ((
        backend: BackendKind,
        courseSlug: string,
        closedExerciseSlugs: string[],
      ) => Promise<unknown>)
    | undefined,
}))

// Swapped per test so a suite can decide what global state holds.
const storedUserData = vi.hoisted(() => ({ read: (): unknown => undefined }))

const cliSettings = vi.hoisted(() => ({ projectsDirectory: "" }))

/** The extension version the previous session recorded. */
const sessionState = vi.hoisted(() => ({ previousVersion: undefined as string | undefined }))

const storedMigration = vi.hoisted(() => ({ outcome: { kind: "done" } as unknown }))

const courseRefresh = vi.hoisted(() => ({ runs: 0, options: [] as unknown[] }))

const registration = vi.hoisted(() => ({ dispose: (): void => {} }))

/** The course titles activation asked the student to trust a course workspace for. */
const trustPrompts = vi.hoisted(() => [] as string[])

/** When set, `ensureLangsUpdated` fails with it. */
const langsDownload = vi.hoisted(() => ({ failure: undefined as Error | undefined }))

/** Whether the window counts as one TestMyCode has no part in yet. */
const deferral = vi.hoisted(() => ({ isAllowed: false }))

// jest-mock-vscode lacks the `env` and `extensions` namespaces, which activation reads, and its
// registration functions return nothing where the real API returns a `Disposable`.
// Past the redesign, so that an update from a redesigned version can be tested.
vi.mock("../../config/constants", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../config/constants")>()),
  EXTENSION_VERSION: "4.2.0",
}))

vi.mock("vscode", async (importOriginal) => {
  const original = await importOriginal<Record<string, unknown>>()
  return {
    ...original,
    env: { appName: "Visual Studio Code" },
    extensions: {
      getExtension: () => ({ packageJSON: { version: "3.0.0" } }),
      onDidChange: () => registration,
    },
    commands: {
      ...(original["commands"] as Record<string, unknown>),
      executeCommand: async (command: string, ...args: unknown[]) => {
        if (command === "setContext") {
          recorded.contextKeys.set(String(args[0]), args[1])
        }
        return undefined
      },
      registerCommand: (id: string, handler: (...args: unknown[]) => unknown) => {
        recorded.registeredCommandIds.push(id)
        recorded.commandHandlers.set(id, handler)
        return registration
      },
    },
    window: {
      ...(original["window"] as Record<string, unknown>),
      registerFileDecorationProvider: () => registration,
      createTreeView: (
        _id: string,
        options: { treeDataProvider: vscode.TreeDataProvider<unknown> },
      ) => {
        recorded.treeDataProviders.push(options.treeDataProvider)
        return registration
      },
      registerWebviewViewProvider: (_id: string, provider: vscode.WebviewViewProvider) => {
        recorded.webviewViewProviders.push(provider)
        return registration
      },
      onDidChangeWindowState: (listener: (state: { focused: boolean }) => void) => {
        recorded.windowStateListeners.push(listener)
        return registration
      },
      onDidChangeActiveTextEditor: () => registration,
      withProgress: (_options: unknown, task: (progress: unknown, token: unknown) => unknown) =>
        task({ report: () => {} }, { isCancellationRequested: false }),
    },
    workspace: {
      ...(original["workspace"] as Record<string, unknown>),
      onDidChangeConfiguration: () => registration,
      onDidChangeWorkspaceFolders: () => registration,
      onDidOpenTextDocument: () => registration,
    },
  }
})

vi.mock("../../ui/treeview/treeview", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  default: class {
    public setSource = (): void => {
      recorded.isCourseViewFilled = true
    }
    public setAccount = ({ loggedIn }: { loggedIn: boolean }): void => {
      recorded.treeLoggedIn.push(loggedIn)
    }
    public setRestricted = (): void => {}
    public refresh = (): void => {}
    public isVisible = false
    public onDidChangeVisibility = (): { dispose: () => void } => ({ dispose: () => {} })
    public onDidRender = (): { dispose: () => void } => ({ dispose: () => {} })
    public dispose = (): void => {
      recorded.uiDisposals += 1
    }
  },
}))

vi.mock("../../panels/TmcPanel", () => ({
  TmcPanel: {
    renderMain: (_context: unknown, _actionContext: unknown, panel: { type: string }) => {
      recorded.panelTypes.push(panel.type)
    },
    showSubmissionViews: () => ({ dispose: () => {} }),
    showLoginScreens: () => ({ dispose: () => {} }),
    isAnyScreenVisible: () => false,
    reloadAddCourse: () => {
      recorded.addCourseReloads += 1
    },
    registerSerializers: () => {
      recorded.serializerRegistrations += 1
      return { dispose: () => {} }
    },
  },
  webviewOptions: () => ({}),
  webviewContent: () => "",
}))

// Captures the writer activation constructs the manager with; nothing else reaches that closure.
vi.mock("../../api/workspaceManager", async (importOriginal) => {
  const original = await importOriginal<typeof import("../../api/workspaceManager")>()
  return {
    ...original,
    default: class extends original.default {
      public constructor(...args: ConstructorParameters<typeof original.default>) {
        super(...args)
        workspaceManagerStub.persistClosedExercises = args[1]
      }
    },
  }
})

vi.mock("../../api/langs", () => ({
  default: class {
    public getSession = async (options?: { timeout?: number }): Promise<unknown> => {
      langsStub.authChecks += 1
      langsStub.authTimeouts.push(options?.timeout)
      await langsStub.authAnswered
      const failure = langsStub.sharedFailure ?? langsStub.authFailure
      return failure ? Err(failure) : Ok(langsStub.authenticated ? { kind: "mooc" } : undefined)
    }
    public listSettings = async (): Promise<unknown> =>
      langsStub.sharedFailure
        ? Err(langsStub.sharedFailure)
        : Ok({ projects_dir: cliSettings.projectsDirectory })
    public listLocalExercises = async (): Promise<unknown> => Ok([])
    public setSetting = async (key: string, value: unknown): Promise<unknown> => {
      langsStub.settingsWritten.push([key, value])
      return Ok.EMPTY
    }
    public on = (event: string, callback: (payload: never) => void): void => {
      langsStub.handlers.set(event, callback)
    }
    public killAllProcesses = (): void => {
      langsStub.killAllProcessesCalls += 1
    }
  },
}))

vi.mock("../../storage", () => ({
  default: class {
    public getUserData = (): unknown => storedUserData.read()
    public getSessionState = (): unknown =>
      sessionState.previousVersion === undefined
        ? undefined
        : { extensionVersion: sessionState.previousVersion }
    public updateSessionState = async (): Promise<void> => {}
    public migrateToLatest = async (): Promise<unknown> => storedMigration.outcome
  },
}))

// It watches editors, chat and extensions through APIs jest-mock-vscode lacks.
vi.mock("../../api/aiRestriction", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  default: class {
    public onDidRefuseWorkspaceFile = (): unknown => registration
    public apply = async (): Promise<void> => {}
    public adopt = async (): Promise<void> => {}
    public dispose = (): void => {}
  },
}))

vi.mock("../../api/workspaceTrustPrompt", () => ({
  promptForCourseWorkspaceTrust: async (_dialog: unknown, courseTitle: string): Promise<void> => {
    trustPrompts.push(courseTitle)
  },
  requestWorkspaceTrust: async (): Promise<void> => {},
}))

// Its record lands beside the module, which under vitest is src/.
vi.mock("../../uninstall", () => ({ recordCli: vi.fn(async () => undefined) }))
vi.mock("../../init/ensureLangsUpdated", () => ({
  ensureLangsUpdated: async (): Promise<unknown> => {
    recorded.commandsRegisteredBeforeCliDownload = [...recorded.registeredCommandIds]
    return langsDownload.failure ? Err(langsDownload.failure) : Ok("/nonexistent/tmc-langs-cli")
  },
}))

vi.mock("../../init/deferredActivation", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  canDeferActivation: async (): Promise<boolean> => deferral.isAllowed,
}))

// Opens the walkthrough without waiting for VS Code to register it; walkthrough.test.ts covers that.
vi.mock("../../window/walkthrough", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  startWalkthroughRegistration: (): void => {},
}))

vi.mock("../../init/verifyCliSchema", () => ({
  verifyCliSchema: async (): Promise<void> => {},
}))

vi.mock("../../actions", () => ({
  onDidFinishSubmission: () => ({ dispose: () => {} }),
  refreshLocalExercises: async (): Promise<unknown> => Ok.EMPTY,
  scanLocalExercises: async (langs: {
    listLocalExercises: () => Promise<unknown>
    listSettings: () => Promise<unknown>
  }): Promise<unknown> => ({
    localExercises: await langs.listLocalExercises(),
    settings: await langs.listSettings(),
  }),
}))

// Only `refreshEverything` (the activation background refresh) actually runs.
vi.mock("../../commands", () => ({
  refreshEverything: async (_context: unknown, options: unknown): Promise<unknown> => {
    courseRefresh.runs += 1
    courseRefresh.options.push(options)
    return Ok.EMPTY
  },
  refreshCourses: async (): Promise<void> => {},
  addNewCourse: async (): Promise<void> => {},
  changeTmcDataPath: async (): Promise<void> => {},
  cleanExercise: async (): Promise<void> => {},
  closeExercise: async (): Promise<void> => {},
  createCourseWorkspaceOffer: () => (): void => {},
  downloadNewExercises: async (): Promise<void> => {},
  downloadOldSubmission: async (): Promise<void> => {},
  logout: async (): Promise<void> => {},
  openCourseWorkspace: async (): Promise<void> => {},
  openExercisesFolder: async (): Promise<void> => {},
  pasteExercise: async (): Promise<void> => {},
  pickCourse: async (): Promise<unknown> => undefined,
  removeCourse: async (): Promise<void> => {},
  resetExercise: async (): Promise<void> => {},
  submitExercise: async (): Promise<unknown> => Ok.EMPTY,
  switchWorkspace: async (): Promise<void> => {},
  testExercise: async (): Promise<void> => {},
  updateExercises: async (): Promise<void> => {},
  wipe: async (): Promise<void> => {},
}))

/** Contexts handed to `activate`, so a test can shut each one down the way VS Code does. */
const activatedContexts: vscode.ExtensionContext[] = []

function disposeActivatedContexts(): void {
  for (const context of activatedContexts.splice(0)) {
    for (const subscription of context.subscriptions) {
      subscription.dispose()
    }
  }
}

function createContext(): vscode.ExtensionContext {
  const globalStorage = tmp.dirSync().name
  const context = {
    subscriptions: [],
    extensionUri: vscode.Uri.file(globalStorage),
    extensionPath: globalStorage,
    globalStorageUri: vscode.Uri.file(globalStorage),
    globalStoragePath: globalStorage,
    globalState: createMockMemento(),
    workspaceState: createMockMemento(),
    asAbsolutePath: (relative: string) => path.join(globalStorage, relative),
    extension: { packageJSON: manifest() },
  } as unknown as vscode.ExtensionContext
  activatedContexts.push(context)
  return context
}

/**
 * An extension context whose global storage path is unwritable: the folder the
 * workspace files go in is occupied by a regular file.
 */
function createContextWithBlockedStorage(): vscode.ExtensionContext {
  const context = createContext()
  fs.writeFileSync(path.join(context.globalStorageUri.fsPath, "workspaces"), "not a folder")
  return context
}

function resetActivationRecording(): void {
  Logger.configure(LogLevel.None)
  recorded.isCourseViewFilled = false
  recorded.contextKeys.clear()
  recorded.registeredCommandIds.length = 0
  recorded.commandHandlers.clear()
  recorded.treeDataProviders.length = 0
  recorded.webviewViewProviders.length = 0
  deferral.isAllowed = false
  recorded.commandsRegisteredBeforeCliDownload = undefined
  recorded.treeLoggedIn.length = 0
  recorded.panelTypes.length = 0
  recorded.uiDisposals = 0
  recorded.serializerRegistrations = 0
  recorded.addCourseReloads = 0
  storedUserData.read = (): unknown => undefined
  storedMigration.outcome = { kind: "done" }
  courseRefresh.runs = 0
  courseRefresh.options.length = 0
  sessionState.previousVersion = undefined
  langsStub.authenticated = false
  langsStub.authChecks = 0
  langsStub.killAllProcessesCalls = 0
  langsStub.settingsWritten.length = 0
  langsStub.handlers.clear()
  langsStub.sharedFailure = undefined
  langsStub.authFailure = undefined
  langsStub.authAnswered = undefined
  langsStub.authTimeouts = []
  langsDownload.failure = undefined
  workspaceManagerStub.persistClosedExercises = undefined
  cliSettings.projectsDirectory = tmp.dirSync().name
  vi.spyOn(vscode.window, "showErrorMessage").mockResolvedValue(undefined)
}

/**
 * The extension's own commands activation ran but never registered.
 *
 * VS Code rejects such a call, and `activateInner` awaits it, so everything after it --
 * the initialization help panel included -- is skipped.
 */
async function unregisteredCommandsRun(context: vscode.ExtensionContext): Promise<string[]> {
  const executeCommand = vi.spyOn(vscode.commands, "executeCommand").mockResolvedValue(undefined)

  await activate(context)

  const registered = new Set(recorded.registeredCommandIds)
  return executeCommand.mock.calls
    .map((call) => String(call[0]))
    .filter((id) => id.startsWith("tmc.") && !registered.has(id))
}

/** What activation had registered by the time it set the context key `key`. */
async function commandsRegisteredWhenContextSet(
  context: vscode.ExtensionContext,
  key: string,
): Promise<string[] | undefined> {
  let registered: string[] | undefined
  vi.spyOn(vscode.commands, "executeCommand").mockImplementation(
    async (command: string, ...args: unknown[]) => {
      if (command === "setContext" && args[0] === key) {
        registered = [...recorded.registeredCommandIds]
      }
      return undefined
    },
  )

  await activate(context)

  return registered
}

suite("activation with unusable storage", function () {
  beforeEach(resetActivationRecording)

  afterEach(function () {
    disposeActivatedContexts()
    vi.restoreAllMocks()
  })

  // The recovery view, help panel and commands run after resource initialization, so a throw
  // there would leave an error message and an empty sidebar.
  test("offers the recovery view instead of aborting", async function () {
    await activate(createContextWithBlockedStorage())

    expect(recorded.contextKeys.get("test-my-code:Degraded")).toBe(true)
    expect(recorded.isCourseViewFilled).toBe(false)
  })

  // The notification and the view's welcome content lead to the help page; opening it
  // unasked would cover whatever the user was doing.
  test("does not open the initialization error help panel by itself", async function () {
    await activate(createContextWithBlockedStorage())

    expect(recorded.panelTypes).toEqual([])
  })

  // A help panel open before the reload is reopened, rather than left as a blank tab.
  test("still restores panels after a window reload", async function () {
    await activate(createContextWithBlockedStorage())

    expect(recorded.serializerRegistrations).toBe(1)
  })

  test("reports the failure once, naming the step, with Show Details", async function () {
    await activate(createContextWithBlockedStorage())

    const calls = vi.mocked(vscode.window.showErrorMessage).mock.calls
    expect(calls).toHaveLength(1)
    const [message, ...buttons] = calls[0] as unknown as [string, ...{ title: string }[]]
    expect(message).not.toContain("Fatal error")
    expect(message).toBe("TestMyCode could not start. Preparing the extension's files failed.")
    expect(buttons.map((button) => button.title)).toEqual(["Show Details"])
  })
})

suite("activation that throws", function () {
  beforeEach(resetActivationRecording)

  afterEach(function () {
    disposeActivatedContexts()
    vi.restoreAllMocks()
  })

  test("leaves the Courses view on the recovery content, not on starting up", async function () {
    vi.spyOn(Logger, "banner").mockImplementation(() => {
      throw new Error("boom")
    })
    vi.spyOn(Logger, "show").mockImplementation(() => {})

    const showErrorMessage = vi
      .spyOn(vscode.window, "showErrorMessage")
      .mockResolvedValue(undefined)

    await activate(createContext())

    expect(recorded.contextKeys.get("test-my-code:Degraded")).toBe(true)
    expect(showErrorMessage).toHaveBeenCalledExactlyOnceWith(
      "TestMyCode could not start. Show Details says what failed.",
      expect.objectContaining({ title: "Show Details" }),
    )
    expect(Logger.show).not.toHaveBeenCalled()
  })
})

suite("initialization error deduplication", function () {
  beforeEach(resetActivationRecording)

  afterEach(function () {
    disposeActivatedContexts()
    vi.restoreAllMocks()
  })

  test("a login check that times out is retried later, not reported", async function () {
    langsStub.authFailure = new TimeoutError("slow network")
    const logError = vi.spyOn(Logger, "error")

    await activate(createContext())

    const loggedSteps = logError.mock.calls.map((call) => String(call[0]))
    expect(loggedSteps.some((m) => m.includes("Checking your login"))).toBe(false)
    expect(vscode.window.showErrorMessage).not.toHaveBeenCalled()
  })

  // The authentication check and the datapath lookup are two separate steps that both
  // fail when the CLI is unreachable -- one problem for the user, so one toast.
  test("shows one notification for every initialization failure together", async function () {
    langsStub.sharedFailure = new Error("tmc-langs-cli is unreachable")
    const logError = vi.spyOn(Logger, "error")

    await activate(createContext())

    const loggedSteps = logError.mock.calls
      .map((call) => String(call[0]))
      .filter((m) => m.includes("Initialization error"))
    // With only one failing step, a missing dedup would pass the toast assertion by accident.
    expect(loggedSteps.some((m) => m.includes("Checking your login"))).toBe(true)
    expect(loggedSteps.some((m) => m.includes("Finding the exercises folder"))).toBe(true)

    const toasts = vi
      .mocked(vscode.window.showErrorMessage)
      .mock.calls.map((call) => String(call[0]))
    expect(toasts).toEqual(["TestMyCode started with a problem. Checking your login failed."])
  })
})

suite("activation with unreadable stored data", function () {
  beforeEach(function () {
    resetActivationRecording()
    storedUserData.read = (): never => {
      throw new CorruptStoredDataError("Stored extension data could not be read.")
    }
  })

  afterEach(function () {
    disposeActivatedContexts()
    vi.restoreAllMocks()
  })

  // Stored data this version cannot parse is recoverable -- the wipe command, a
  // downgrade -- but only if the user is given somewhere to start.
  test("offers the recovery view instead of aborting", async function () {
    await activate(createContext())

    expect(recorded.contextKeys.get("test-my-code:Degraded")).toBe(true)
    expect(vi.mocked(vscode.window.showErrorMessage)).toHaveBeenCalledOnce()
  })

  test("runs no command it left unregistered", async function () {
    expect(await unregisteredCommandsRun(createContext())).toEqual([])
  })

  test("blames the stored courses, not the workspace files", async function () {
    const logError = vi.spyOn(Logger, "error")

    await activate(createContext())

    const failedSteps = logError.mock.calls
      .map((call) => String(call[0]))
      .filter((m) => m.includes("Initialization error"))
    expect(failedSteps).toEqual(["Initialization error: Reading your stored courses failed."])
  })
})

suite("activation whose migration fails", function () {
  beforeEach(resetActivationRecording)

  afterEach(function () {
    disposeActivatedContexts()
    vi.restoreAllMocks()
  })

  // Reading v3 now would find nothing and show an empty course list as if it were real.
  test("degrades instead of reading courses it left unmigrated", async function () {
    storedMigration.outcome = {
      kind: "failed",
      error: new StoredDataMigrationError("unreadable", "migration log"),
      hasMigratedUserData: false,
    }

    await activate(createContext())

    expect(recorded.contextKeys.get("test-my-code:Degraded")).toBe(true)
    expect(recorded.isCourseViewFilled).toBe(false)
    expect(vi.mocked(vscode.window.showErrorMessage)).toHaveBeenCalledExactlyOnceWith(
      "TestMyCode could not start. Migrating stored data failed.",
      expect.objectContaining({ title: "Show Details" }),
    )
  })

  test("starts with the courses when only a later step failed", async function () {
    storedMigration.outcome = {
      kind: "failed",
      error: new StoredDataMigrationError("langs crashed", "migration log"),
      hasMigratedUserData: true,
    }

    await activate(createContext())

    expect(recorded.contextKeys.get("test-my-code:Degraded")).toBe(false)
    expect(recorded.isCourseViewFilled).toBe(true)
  })
})

suite("activation with usable storage", function () {
  beforeEach(resetActivationRecording)

  afterEach(function () {
    disposeActivatedContexts()
    vi.restoreAllMocks()
  })

  test("fills the Courses view and offers no recovery", async function () {
    await activate(createContext())

    expect(recorded.contextKeys.get("test-my-code:Degraded")).toBe(false)
    expect(recorded.contextKeys.get("test-my-code:Initialized")).toBe(true)
    expect(recorded.isCourseViewFilled).toBe(true)
    expect(recorded.panelTypes).toEqual([])
    expect(recorded.serializerRegistrations).toBe(1)
    expect(vscode.window.showErrorMessage).not.toHaveBeenCalled()
  })

  // VS Code rejects a command it cannot find, so an entry this key uncovers before its
  // command exists errors the moment the user picks it.
  test("registers the commands this key uncovers before setting it", async function () {
    const registered = await commandsRegisteredWhenContextSet(
      createContext(),
      "test-my-code:Initialized",
    )

    expect(registered).toBeDefined()
    expect(registered).toContain("tmc.addNewCourse")
    expect(registered).toContain("tmc.testExercise")
  })

  // "Show Logs" must be reachable while a stalled CLI download is what needs a look; the final
  // registered set cannot show the order.
  test("registers the service-free commands before downloading the CLI", async function () {
    await activate(createContext())

    expect(recorded.commandsRegisteredBeforeCliDownload).toContain("tmc.logs")
  })

  test("runs no command it left unregistered", async function () {
    expect(await unregisteredCommandsRun(createContext())).toEqual([])
  })
})

/** Opens the window on the course workspace of a mooc course `a-course`. */
function openCourseWorkspace(context: vscode.ExtensionContext): void {
  const workspaceFile = path.join(
    context.globalStorageUri.fsPath,
    "workspaces",
    workspaceFileName("a-course", "mooc"),
  )
  Object.defineProperty(vscode.workspace, "workspaceFile", {
    value: vscode.Uri.file(workspaceFile),
    configurable: true,
  })
}

suite("activation in a course workspace", function () {
  let isTrusted: boolean

  beforeEach(function () {
    resetActivationRecording()
    trustPrompts.length = 0
    isTrusted = false
    Object.defineProperty(vscode.workspace, "isTrusted", {
      get: () => isTrusted,
      configurable: true,
    })
  })

  afterEach(function () {
    disposeActivatedContexts()
    Object.defineProperty(vscode.workspace, "isTrusted", {
      value: true,
      configurable: true,
      writable: true,
    })
    Object.defineProperty(vscode.workspace, "workspaceFile", {
      value: undefined,
      configurable: true,
    })
    vi.restoreAllMocks()
  })

  test("asks to trust it while it is untrusted", async function () {
    const context = createContext()
    openCourseWorkspace(context)

    await activate(context)

    expect(trustPrompts).toEqual(["a-course"])
  })

  test("asks nothing once it is trusted", async function () {
    isTrusted = true
    const context = createContext()
    openCourseWorkspace(context)

    await activate(context)

    expect(trustPrompts).toEqual([])
  })

  test("asks nothing outside a course workspace", async function () {
    await activate(createContext())

    expect(trustPrompts).toEqual([])
  })

  test("closes the secondary side bar when its course does not allow AI", async function () {
    const executeCommand = vi.spyOn(vscode.commands, "executeCommand").mockResolvedValue(undefined)
    const context = createContext()
    openCourseWorkspace(context)

    await activate(context)

    expect(executeCommand).toHaveBeenCalledWith("workbench.action.closeAuxiliaryBar")
  })

  test("leaves the secondary side bar alone outside a course workspace", async function () {
    const executeCommand = vi.spyOn(vscode.commands, "executeCommand").mockResolvedValue(undefined)

    await activate(createContext())

    expect(executeCommand).not.toHaveBeenCalledWith("workbench.action.closeAuxiliaryBar")
  })
})

// The only failure reachable here that leaves the resources and the stored data intact.
suite("activation without the CLI", function () {
  beforeEach(function () {
    resetActivationRecording()
    langsDownload.failure = new Error("tmc-langs-cli could not be downloaded")
  })

  afterEach(function () {
    disposeActivatedContexts()
    vi.restoreAllMocks()
  })

  test("offers the recovery view instead of aborting", async function () {
    await activate(createContext())

    expect(recorded.contextKeys.get("test-my-code:Degraded")).toBe(true)
    expect(vi.mocked(vscode.window.showErrorMessage)).toHaveBeenCalledOnce()
  })

  test("runs no command it left unregistered", async function () {
    expect(await unregisteredCommandsRun(createContext())).toEqual([])
  })
})

suite("the record of a course's closed exercises", function () {
  beforeEach(resetActivationRecording)

  afterEach(function () {
    disposeActivatedContexts()
    vi.restoreAllMocks()
  })

  // The manager skips a write it believes it already made, so a key that differs from the one
  // `refreshLocalExercises` reads strands closed exercises.
  test("writes it to the backend-tagged settings key", async function () {
    await activate(createContext())

    expect(workspaceManagerStub.persistClosedExercises).toBeDefined()
    await workspaceManagerStub.persistClosedExercises?.("mooc", "mooc-python-course", [
      "mooc_hello",
    ])

    expect(langsStub.settingsWritten).toEqual([
      ["closed-exercises-for-mooc:mooc-python-course", ["mooc_hello"]],
    ])
  })
})

suite("the maintenance poll", function () {
  beforeEach(function () {
    resetActivationRecording()
    vi.useFakeTimers()
  })

  afterEach(function () {
    disposeActivatedContexts()
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  // Each round is a cold CLI process start, and it can only observe a session that a
  // logged-out user does not have.
  test("asks the CLI nothing while logged out", async function () {
    await activate(createContext())
    const checksDuringActivation = langsStub.authChecks

    await vi.advanceTimersByTimeAsync(EXERCISE_CHECK_INTERVAL * 3)

    expect(langsStub.authChecks).toBe(checksDuringActivation)
  })

  test("rechecks the session while logged in", async function () {
    langsStub.authenticated = true
    await activate(createContext())
    const checksDuringActivation = langsStub.authChecks

    await vi.advanceTimersByTimeAsync(EXERCISE_CHECK_INTERVAL)

    expect(langsStub.authChecks).toBe(checksDuringActivation + 1)
  })

  test("stops once the context is disposed", async function () {
    langsStub.authenticated = true
    await activate(createContext())
    disposeActivatedContexts()
    const checksBeforeAdvancing = langsStub.authChecks

    await vi.advanceTimersByTimeAsync(EXERCISE_CHECK_INTERVAL * 3)

    expect(langsStub.authChecks).toBe(checksBeforeAdvancing)
  })
})

suite("a slow startup login check", function () {
  beforeEach(function () {
    resetActivationRecording()
    vi.useFakeTimers()
  })

  afterEach(function () {
    disposeActivatedContexts()
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  test("does not hold activation back, and shows the login as being checked", async function () {
    const answer = Promise.withResolvers<void>()
    langsStub.authAnswered = answer.promise
    langsStub.authenticated = true

    const activation = activate(createContext())
    await vi.advanceTimersByTimeAsync(STARTUP_AUTH_CHECK_WAIT)
    await activation

    expect(recorded.contextKeys.get("test-my-code:Initialized")).toBe(true)
    expect(recorded.contextKeys.get("test-my-code:CheckingLogin")).toBe(true)
    expect(courseRefresh.runs).toBe(0)

    answer.resolve()
    await vi.waitFor(() => expect(courseRefresh.runs).toBe(1))
    expect(recorded.contextKeys.get("test-my-code:CheckingLogin")).toBe(false)
    expect(recorded.contextKeys.get("test-my-code:LoggedIn")).toBe(true)
  })

  test("one that times out is retried within seconds, not a minute", async function () {
    langsStub.authFailure = new TimeoutError("slow network")
    await activate(createContext())
    const checksDuringActivation = langsStub.authChecks

    await vi.advanceTimersByTimeAsync(FIRST_AUTH_RETRY_DELAY)

    expect(langsStub.authChecks).toBe(checksDuringActivation + 1)
    expect(recorded.contextKeys.get("test-my-code:CheckingLogin")).toBe(true)
  })

  test("retries with the startup check's timeout, waiting twice as long each time", async function () {
    langsStub.authFailure = new TimeoutError("slow network")
    await activate(createContext())
    const checksDuringActivation = langsStub.authChecks

    await vi.advanceTimersByTimeAsync(FIRST_AUTH_RETRY_DELAY)
    await vi.advanceTimersByTimeAsync(2 * FIRST_AUTH_RETRY_DELAY - 1)
    expect(langsStub.authChecks).toBe(checksDuringActivation + 1)
    await vi.advanceTimersByTimeAsync(1)

    expect(langsStub.authChecks).toBe(checksDuringActivation + 2)
    expect(langsStub.authTimeouts.slice(-2)).toEqual([
      STARTUP_AUTH_CHECK_TIMEOUT,
      STARTUP_AUTH_CHECK_TIMEOUT,
    ])
  })

  test("retries at once when the window regains focus, then backs off afresh", async function () {
    recorded.windowStateListeners.length = 0
    langsStub.authFailure = new TimeoutError("slow network")
    await activate(createContext())
    await vi.advanceTimersByTimeAsync(FIRST_AUTH_RETRY_DELAY + 2 * FIRST_AUTH_RETRY_DELAY)
    const checksBeforeFocus = langsStub.authChecks

    langsStub.authFailure = undefined
    langsStub.authenticated = true
    focus()
    await vi.waitFor(() => expect(courseRefresh.runs).toBe(1))

    expect(langsStub.authChecks).toBe(checksBeforeFocus + 1)
    expect(recorded.contextKeys.get("test-my-code:CheckingLogin")).toBe(false)
    await vi.advanceTimersByTimeAsync(DEFERRED_AUTH_CHECK_DELAY)
    expect(langsStub.authChecks).toBe(checksBeforeFocus + 1)
  })
})

suite("the startup course refresh", function () {
  beforeEach(function () {
    resetActivationRecording()
    langsStub.authenticated = true
  })

  afterEach(function () {
    disposeActivatedContexts()
    vi.restoreAllMocks()
  })

  // Progress may have changed outside VS Code since, e.g. a submission made in the browser.
  test("runs even right after another window's refresh", async function () {
    await activate(createContext())
    await vi.waitFor(() => expect(courseRefresh.runs).toBe(1))

    await activate(createContext())

    await vi.waitFor(() => expect(courseRefresh.runs).toBe(2))
  })

  test("offers nothing in a window another one has just switched to", async function () {
    const context = createContext()
    const switchedTo = path.join(context.globalStorageUri.fsPath, "a.code-workspace")
    await new CourseWorkspaceSwitches(context.globalStorageUri.fsPath).record(switchedTo, {
      isWalkthroughOpen: false,
      aiOffSettingsWritten: [],
    })
    Object.defineProperty(vscode.workspace, "workspaceFile", {
      value: vscode.Uri.file(switchedTo),
      configurable: true,
    })
    try {
      await activate(context)
    } finally {
      Object.defineProperty(vscode.workspace, "workspaceFile", {
        value: undefined,
        configurable: true,
      })
    }

    await vi.waitFor(() =>
      expect(courseRefresh.options).toEqual([
        { silent: true, isPromptless: true, skipsRecentlyLostCourses: true },
      ]),
    )
  })
})

suite("the Courses view on startup", function () {
  beforeEach(resetActivationRecording)

  afterEach(function () {
    disposeActivatedContexts()
    vi.restoreAllMocks()
  })

  test("shows in a window a course workspace switch opened", async function () {
    const executeCommand = vi.spyOn(vscode.commands, "executeCommand").mockResolvedValue(undefined)
    const context = createContext()
    const switchedTo = path.join(context.globalStorageUri.fsPath, "a.code-workspace")
    await new CourseWorkspaceSwitches(context.globalStorageUri.fsPath).record(switchedTo, {
      isWalkthroughOpen: false,
      aiOffSettingsWritten: [],
    })
    Object.defineProperty(vscode.workspace, "workspaceFile", {
      value: vscode.Uri.file(switchedTo),
      configurable: true,
    })
    try {
      await activate(context)
    } finally {
      Object.defineProperty(vscode.workspace, "workspaceFile", {
        value: undefined,
        configurable: true,
      })
    }

    expect(executeCommand).toHaveBeenCalledWith("workbench.view.extension.tmc")
  })

  test("reopens the walkthrough the switching window showed", async function () {
    const executeCommand = vi.spyOn(vscode.commands, "executeCommand").mockResolvedValue(undefined)
    const context = createContext()
    const switchedTo = path.join(context.globalStorageUri.fsPath, "a.code-workspace")
    await new CourseWorkspaceSwitches(context.globalStorageUri.fsPath).record(switchedTo, {
      isWalkthroughOpen: true,
      aiOffSettingsWritten: [],
    })
    Object.defineProperty(vscode.workspace, "workspaceFile", {
      value: vscode.Uri.file(switchedTo),
      configurable: true,
    })
    try {
      await activate(context)
    } finally {
      Object.defineProperty(vscode.workspace, "workspaceFile", {
        value: undefined,
        configurable: true,
      })
    }

    await vi.waitFor(() =>
      expect(executeCommand).toHaveBeenCalledWith(
        "workbench.action.openWalkthrough",
        expect.objectContaining({ category: WALKTHROUGH }),
        false,
      ),
    )
  })

  test("puts code the student opened back in front of the reopened walkthrough", async function () {
    const executeCommand = vi.spyOn(vscode.commands, "executeCommand").mockResolvedValue(undefined)
    const showTextDocument = vi
      .spyOn(vscode.window, "showTextDocument")
      .mockResolvedValue(undefined as never)
    const studentEditor = {
      document: { uri: vscode.Uri.file("/exercise/src/main.py") },
      viewColumn: vscode.ViewColumn.One,
    } as unknown as vscode.TextEditor
    Object.defineProperty(vscode.window, "activeTextEditor", {
      value: studentEditor,
      configurable: true,
    })
    const context = createContext()
    const switchedTo = path.join(context.globalStorageUri.fsPath, "a.code-workspace")
    await new CourseWorkspaceSwitches(context.globalStorageUri.fsPath).record(switchedTo, {
      isWalkthroughOpen: true,
      aiOffSettingsWritten: [],
    })
    Object.defineProperty(vscode.workspace, "workspaceFile", {
      value: vscode.Uri.file(switchedTo),
      configurable: true,
    })
    try {
      await activate(context)
      await vi.waitFor(() =>
        expect(showTextDocument).toHaveBeenCalledWith(
          studentEditor.document,
          vscode.ViewColumn.One,
        ),
      )
    } finally {
      Object.defineProperty(vscode.workspace, "workspaceFile", {
        value: undefined,
        configurable: true,
      })
      Object.defineProperty(vscode.window, "activeTextEditor", {
        value: undefined,
        configurable: true,
      })
    }
    expect(executeCommand).not.toHaveBeenCalledWith("tmc.courseDetails", expect.anything())
  })

  test("is left to VS Code in any other window", async function () {
    const executeCommand = vi.spyOn(vscode.commands, "executeCommand").mockResolvedValue(undefined)

    await activate(createContext())

    expect(executeCommand).not.toHaveBeenCalledWith("workbench.view.extension.tmc")
  })
})

const focus = (): void =>
  recorded.windowStateListeners.forEach((listener) => listener({ focused: true }))

suite("the refresh on regaining focus", function () {
  beforeEach(function () {
    resetActivationRecording()
    recorded.windowStateListeners.length = 0
    langsStub.authenticated = true
    vi.useFakeTimers()
  })

  afterEach(function () {
    disposeActivatedContexts()
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  test("refreshes once a while has passed since the last refresh, and not sooner", async function () {
    await activate(createContext())
    await vi.waitFor(() => expect(courseRefresh.runs).toBe(1))

    focus()
    await vi.advanceTimersByTimeAsync(0)
    expect(courseRefresh.runs).toBe(1)

    await vi.advanceTimersByTimeAsync(FOCUS_REFRESH_INTERVAL)
    focus()
    await vi.waitFor(() => expect(courseRefresh.runs).toBe(2))
  })

  test("does nothing while logged out", async function () {
    langsStub.authenticated = false
    await activate(createContext())
    await vi.advanceTimersByTimeAsync(FOCUS_REFRESH_INTERVAL)

    focus()
    await vi.advanceTimersByTimeAsync(0)

    expect(courseRefresh.runs).toBe(0)
  })
})

suite("shutdown", function () {
  beforeEach(resetActivationRecording)

  afterEach(function () {
    disposeActivatedContexts()
    vi.restoreAllMocks()
  })

  // `wipe` disposes the context by hand and VS Code does it on deactivation, so
  // everything activation starts has to hang off `context.subscriptions`.
  test("disposing the context kills the CLI processes and the tree view", async function () {
    await activate(createContext())

    disposeActivatedContexts()

    expect(langsStub.killAllProcessesCalls).toBe(1)
    expect(recorded.uiDisposals).toBe(1)
  })
})

suite("notifications from the CLI", function () {
  beforeEach(function () {
    resetActivationRecording()
    vi.spyOn(vscode.window, "showWarningMessage").mockResolvedValue(undefined)
  })

  afterEach(function () {
    disposeActivatedContexts()
    vi.restoreAllMocks()
  })

  // The CLI is the only thing that knows a student's toolchain is too old to run
  // their tests, and it says so through this event.
  test("shows a CLI warning to the user", async function () {
    await activate(createContext())

    const onNotification = langsStub.handlers.get("notification")
    expect(onNotification).toBeDefined()
    onNotification?.({
      message: "Your Python is out of date.",
      "notification-kind": "warning",
    } as never)

    expect(vi.mocked(vscode.window.showWarningMessage).mock.calls[0]?.[0]).toContain(
      "Your Python is out of date.",
    )
  })
})

function createContextWithUnwritableWorkspaceFile(): vscode.ExtensionContext {
  const context = createContext()
  const workspaceFileFolder = path.join(context.globalStorageUri.fsPath, "workspaces")
  fs.mkdirSync(workspaceFileFolder, { recursive: true })
  fs.writeFileSync(path.join(workspaceFileFolder, "not-a-folder"), "")
  return context
}

suite("activation in a workspace the migration cannot use in place", function () {
  const workspaceName = "python-course.code-workspace"

  beforeEach(function () {
    resetActivationRecording()
    storedMigration.outcome = { kind: "needsReload", workspaceName, hasMigratedUserData: false }
  })

  afterEach(function () {
    disposeActivatedContexts()
    vi.restoreAllMocks()
  })

  test("reopens the window on the workspace file it wrote", async function () {
    const executeCommand = vi.spyOn(vscode.commands, "executeCommand").mockResolvedValue(undefined)
    const context = createContext()

    await activate(context)

    const workspaceFile = path.join(context.globalStorageUri.fsPath, "workspaces", workspaceName)
    expect(fs.existsSync(workspaceFile)).toBe(true)
    expect(executeCommand).toHaveBeenCalledWith(
      "vscode.openFolder",
      expect.objectContaining({ fsPath: workspaceFile }),
    )
  })

  // The Courses view's source is set after this return. The service-free commands do register,
  // but `vscode.openFolder` reloads into a fresh host, so nothing collides.
  test("fills no view before the reload", async function () {
    await activate(createContext())

    expect(recorded.isCourseViewFilled).toBe(false)
    expect(recorded.registeredCommandIds).toContain("tmc.logs")
  })

  suite("when the workspace cannot be reopened", function () {
    const unwritableWorkspaceName = path.join("not-a-folder", workspaceName)

    test("degrades when the courses are not migrated yet", async function () {
      storedMigration.outcome = {
        kind: "needsReload",
        workspaceName: unwritableWorkspaceName,
        hasMigratedUserData: false,
      }

      await activate(createContextWithUnwritableWorkspaceFile())

      expect(recorded.contextKeys.get("test-my-code:Degraded")).toBe(true)
      expect(recorded.isCourseViewFilled).toBe(false)
    })

    test("starts with the courses an earlier start migrated", async function () {
      storedMigration.outcome = {
        kind: "needsReload",
        workspaceName: unwritableWorkspaceName,
        hasMigratedUserData: true,
      }

      await activate(createContextWithUnwritableWorkspaceFile())

      expect(recorded.contextKeys.get("test-my-code:Degraded")).toBe(false)
      expect(recorded.isCourseViewFilled).toBe(true)
    })
  })
})

suite("the first start of a new version", function () {
  beforeEach(function () {
    resetActivationRecording()
    vi.spyOn(vscode.window, "showInformationMessage").mockResolvedValue(undefined)
  })

  afterEach(function () {
    disposeActivatedContexts()
    vi.restoreAllMocks()
  })

  test("a fresh install opens the walkthrough", async function () {
    const executeCommand = vi.spyOn(vscode.commands, "executeCommand").mockResolvedValue(undefined)

    await activate(createContext())

    await vi.waitFor(() =>
      expect(executeCommand).toHaveBeenCalledWith(
        "workbench.action.openWalkthrough",
        { category: WALKTHROUGH, step: "logIn" },
        false,
      ),
    )
    expect(recorded.panelTypes).toEqual([])
  })

  // Opening a panel, or even a toast, unasked on every update covers whatever the user was doing.
  test("an update from before the redesign tells once what moved, with the changelog a click away", async function () {
    sessionState.previousVersion = "0.1.0"

    await activate(createContext())

    expect(vscode.window.showInformationMessage).toHaveBeenCalledWith(
      expect.stringContaining("looks different"),
      expect.objectContaining({ title: "What's New" }),
      expect.objectContaining({ title: "Show Courses" }),
    )
  })

  test("an update says so in the status bar alone", async function () {
    sessionState.previousVersion = `${EXTENSION_VERSION.split(".")[0]}.0.0`
    const executeCommand = vi.spyOn(vscode.commands, "executeCommand").mockResolvedValue(undefined)
    const setStatusBarMessage = vi.spyOn(vscode.window, "setStatusBarMessage")

    await activate(createContext())

    expect(executeCommand).not.toHaveBeenCalledWith(
      "workbench.action.openWalkthrough",
      expect.anything(),
      false,
    )
    expect(vscode.window.showInformationMessage).not.toHaveBeenCalled()
    expect(setStatusBarMessage).toHaveBeenCalledWith(
      `TestMyCode was updated to ${EXTENSION_VERSION}.`,
      expect.any(Number),
    )
  })

  // VS Code itself opens a walkthrough new to it in a window where the extension was updated.
  test("an update keeps the walkthrough unlisted, so VS Code does not open it", async function () {
    sessionState.previousVersion = "1.0.0"
    const executeCommand = vi.spyOn(vscode.commands, "executeCommand").mockResolvedValue(undefined)

    await activate(createContext())

    expect(executeCommand).not.toHaveBeenCalledWith(
      "setContext",
      "test-my-code:WalkthroughListed",
      true,
    )
  })

  test("a fresh install and a start of the same version list the walkthrough", async function () {
    const executeCommand = vi.spyOn(vscode.commands, "executeCommand").mockResolvedValue(undefined)
    const listings = (): number =>
      executeCommand.mock.calls.filter(
        ([command, key, value]) =>
          command === "setContext" && key === "test-my-code:WalkthroughListed" && value === true,
      ).length

    await activate(createContext())
    const listingsOnInstall = listings()
    sessionState.previousVersion = EXTENSION_VERSION
    await activate(createContext())

    expect(listingsOnInstall).toBeGreaterThan(0)
    expect(listings()).toBeGreaterThan(listingsOnInstall)
  })

  test("a patch release says nothing", async function () {
    sessionState.previousVersion = EXTENSION_VERSION.replace(/\d+$/, "0")

    await activate(createContext())

    expect(vscode.window.showInformationMessage).not.toHaveBeenCalled()
  })
})

function createdStatusBarItemIds(): unknown[] {
  return vi.mocked(vscode.window.createStatusBarItem).mock.calls.map(([id]) => id)
}

suite("status bar", function () {
  beforeEach(function () {
    resetActivationRecording()
  })

  afterEach(function () {
    disposeActivatedContexts()
    vi.restoreAllMocks()
  })

  test("a ready activation creates the account, exercise and background items", async function () {
    vi.mocked(vscode.window.createStatusBarItem).mockClear()

    await activate(createContext())

    expect(createdStatusBarItemIds()).toEqual([
      "tmc.background",
      "tmc.account",
      "tmc.activeExercise",
    ])
    expect(recorded.contextKeys.get("test-my-code:HasCourses")).toBe(false)
  })

  // Their commands are defined only when ready; the background item shows the start itself.
  test("a failed activation shows neither the account nor the exercise item", async function () {
    vi.mocked(vscode.window.createStatusBarItem).mockClear()
    langsDownload.failure = new Error("no network")

    await activate(createContext())

    expect(createdStatusBarItemIds()).toEqual(["tmc.background"])
  })

  test("an unexpected logout marks the account item's session expired", async function () {
    langsStub.authenticated = true
    vi.mocked(vscode.window.createStatusBarItem).mockClear()
    vi.spyOn(vscode.window, "showWarningMessage").mockResolvedValue(undefined)

    await activate(createContext())
    const account = vi.mocked(vscode.window.createStatusBarItem).mock.results[1]
      ?.value as vscode.StatusBarItem
    expect(account.text).toContain("MOOC.fi")

    langsStub.authenticated = false
    await (langsStub.handlers.get("logout") as (expected: boolean) => Promise<void>)(false)

    expect(account.text).toContain("Logged Out")
  })

  test("a login or logout reloads the add-course screen, and a check that changes neither does not", async function () {
    langsStub.authenticated = true
    vi.spyOn(vscode.window, "showWarningMessage").mockResolvedValue(undefined)
    await activate(createContext())
    const logout = langsStub.handlers.get("logout") as (expected: boolean) => Promise<void>

    await logout(false)
    expect(recorded.addCourseReloads).toBe(0)

    langsStub.authenticated = false
    await logout(false)
    expect(recorded.addCourseReloads).toBe(1)

    await (langsStub.handlers.get("login") as () => Promise<void>)()
    expect(recorded.addCourseReloads).toBe(2)
  })

  // The other credential may still be good, so a rejected one is checked, not trusted.
  test("an unexpected logout that leaves a session warns nothing", async function () {
    langsStub.authenticated = true
    const showWarningMessage = vi
      .spyOn(vscode.window, "showWarningMessage")
      .mockResolvedValue(undefined)

    await activate(createContext())
    await (langsStub.handlers.get("logout") as (expected: boolean) => Promise<void>)(false)

    expect(showWarningMessage).not.toHaveBeenCalled()
  })

  test("a degraded activation's expiry warning offers no login it cannot run", async function () {
    langsStub.authenticated = true
    const showWarningMessage = vi
      .spyOn(vscode.window, "showWarningMessage")
      .mockResolvedValue(undefined)
    storedUserData.read = (): unknown => {
      throw new Error("unparseable stored data")
    }

    await activate(createContext())
    langsStub.authenticated = false
    await (langsStub.handlers.get("logout") as (expected: boolean) => Promise<void>)(false)

    expect(showWarningMessage).toHaveBeenCalledExactlyOnceWith("You were logged out. Log in again.")
  })
})

suite("activation in a window TestMyCode has no part in yet", function () {
  beforeEach(function () {
    resetActivationRecording()
    deferral.isAllowed = true
  })

  afterEach(function () {
    disposeActivatedContexts()
    vi.restoreAllMocks()
  })

  test("stays light: no CLI, no login check, only stand-ins for its commands", async function () {
    await activate(createContext())

    expect(recorded.commandsRegisteredBeforeCliDownload).toBeUndefined()
    expect(langsStub.authChecks).toBe(0)
    expect(recorded.registeredCommandIds).toEqual(
      manifestCommandsOf(manifest()).map(({ command }) => command),
    )
    expect(recorded.contextKeys.has("test-my-code:Initialized")).toBe(false)
  })

  test("a fresh install still opens the walkthrough", async function () {
    const executeCommand = vi.spyOn(vscode.commands, "executeCommand").mockResolvedValue(undefined)

    await activate(createContext())

    await vi.waitFor(() =>
      expect(executeCommand).toHaveBeenCalledWith(
        "workbench.action.openWalkthrough",
        WALKTHROUGH,
        false,
      ),
    )
  })

  test("a patch version change lists the walkthrough, as a full activation does", async function () {
    sessionState.previousVersion = EXTENSION_VERSION.replace(/\d+$/, (patch) =>
      String(Number(patch) > 0 ? Number(patch) - 1 : 1),
    )
    const executeCommand = vi.spyOn(vscode.commands, "executeCommand").mockResolvedValue(undefined)

    await activate(createContext())

    expect(executeCommand).toHaveBeenCalledWith(
      "setContext",
      "test-my-code:WalkthroughListed",
      true,
    )
    expect(executeCommand).not.toHaveBeenCalledWith(
      "workbench.action.openWalkthrough",
      WALKTHROUGH,
      false,
    )
  })

  test("an update opens nothing, and keeps the walkthrough unlisted", async function () {
    sessionState.previousVersion = "1.0.0"
    const executeCommand = vi.spyOn(vscode.commands, "executeCommand").mockResolvedValue(undefined)

    await activate(createContext())

    expect(executeCommand.mock.calls.filter(([command]) => command !== "setContext")).toEqual([])
    expect(executeCommand).not.toHaveBeenCalledWith(
      "setContext",
      "test-my-code:WalkthroughListed",
      true,
    )
  })

  test("lists the walkthrough before opening it on a fresh install", async function () {
    const executeCommand = vi.spyOn(vscode.commands, "executeCommand").mockResolvedValue(undefined)

    await activate(createContext())

    await vi.waitFor(() =>
      expect(executeCommand).toHaveBeenCalledWith(
        "workbench.action.openWalkthrough",
        WALKTHROUGH,
        false,
      ),
    )
    const commands = executeCommand.mock.calls.map(([command, key]) =>
      command === "setContext" ? `${command} ${String(key)}` : command,
    )
    const listed = commands.indexOf("setContext test-my-code:WalkthroughListed")
    expect(listed).toBeGreaterThanOrEqual(0)
    expect(listed).toBeLessThan(commands.indexOf("workbench.action.openWalkthrough"))
  })

  test("marks the window light, for the palette's entry commands, until it activates fully", async function () {
    await activate(createContext())
    expect(recorded.contextKeys.get("test-my-code:Light")).toBe(true)

    await recorded.commandHandlers.get("tmc.showMoocLogin")?.()

    expect(recorded.contextKeys.get("test-my-code:Light")).toBe(false)
  })

  test("running one of its commands activates fully, then runs it", async function () {
    await activate(createContext())
    const executeCommand = vi.spyOn(vscode.commands, "executeCommand").mockResolvedValue(undefined)

    await recorded.commandHandlers.get("tmc.showMoocLogin")?.("argument")

    expect(recorded.commandsRegisteredBeforeCliDownload).toBeDefined()
    expect(langsStub.authChecks).toBeGreaterThan(0)
    const commands = executeCommand.mock.calls.map(([command, key]) =>
      command === "setContext" ? `${command} ${String(key)}` : command,
    )
    expect(commands.indexOf("setContext test-my-code:Initialized")).toBeGreaterThanOrEqual(0)
    expect(commands.lastIndexOf("tmc.showMoocLogin")).toBeGreaterThan(
      commands.indexOf("setContext test-my-code:Initialized"),
    )
    expect(executeCommand).toHaveBeenCalledWith("tmc.showMoocLogin", "argument")
  })

  test("showing the sidebar activates fully, once", async function () {
    await activate(createContext())
    const [provider] = recorded.webviewViewProviders

    for (let shown = 0; shown < 2; shown += 1) {
      void provider?.resolveWebviewView(fakeWebviewView(), {} as never, {} as never)
    }

    await vi.waitFor(() => expect(recorded.contextKeys.get("test-my-code:Initialized")).toBe(true))
    expect(recorded.serializerRegistrations).toBe(1)
  })
})

/** A visible webview view whose document never answers. */
function fakeWebviewView(): vscode.WebviewView {
  return {
    visible: true,
    webview: {
      options: {},
      html: "",
      cspSource: "",
      asWebviewUri: (uri: vscode.Uri) => uri,
      onDidReceiveMessage: () => registration,
      postMessage: () => Promise.resolve(true),
    },
    onDidChangeVisibility: () => registration,
    onDidDispose: () => registration,
    show: () => {},
  } as unknown as vscode.WebviewView
}
