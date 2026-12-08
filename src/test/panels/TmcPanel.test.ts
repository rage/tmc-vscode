import * as fs from "fs"
import * as path from "path"

import { Err, Ok } from "ts-results"
import * as vscode from "vscode"

import type {
  BackendKind,
  CourseHomeView,
  ExerciseIdentifier,
  ExerciseSubmissionPanel,
  ExtensionToWebview,
  Panel,
  SubmissionView,
  CourseIdentifier,
} from "../../../shared/lib"
import { ActionKeys, LocalCourseData, makeMoocKind, makeTmcKind } from "../../../shared/lib"
import * as actions from "../../actions"
import type { ActionContext } from "../../actions/types"
import type WorkspaceManager from "../../api/workspaceManager"
import { TMC_BACKEND_URL } from "../../config/constants"
import type { UserData } from "../../config/userdata"
import {
  AuthorizationError,
  BottleneckError,
  CliVerificationError,
  InitializationError,
  presentationFor,
  RateLimitedError,
  StoredDataMigrationError,
} from "../../errors"
import type { PanelMessage } from "../../panels/router"
import { initializationErrorHelpPanel, nextPanelId } from "../../panels/routes"
import { standingView, submitFailedView } from "../../panels/submissionView"
import {
  MAIN_PANEL_VIEW_TYPE,
  READY_TIMEOUT_MS,
  REMOTE_READY_TIMEOUT_MS,
  SIDE_PANEL_VIEW_TYPE,
  TmcPanel,
} from "../../panels/TmcPanel"
import { loginScreens } from "../../ui/loginScreens"
import { recentPolicyChanges } from "../../ui/recentPolicyChanges"
import { shownCourseHome } from "../../ui/shownCourseHome"
import { submissionViews } from "../../ui/submissionViews"
import type CoursesTree from "../../ui/treeview/treeview"
import { Logger } from "../../utilities"
import {
  moocCourseExercise,
  moocLocalCourse,
  tmcCourseExercise,
  tmcLocalCourse,
} from "../fixtures/courses"
import { idOfMoocExercise, idOfTmcCourse, idOfTmcExercise } from "../fixtures/identifiers"
import { createDegradedContext, createMockActionContext } from "../mocks/actionContext"
import { createMockContext } from "../mocks/vscode"
import { holdAction } from "../support/actions"
import { createFakeWebviewPanel } from "../support/webviewPanel"

// Mounts a fresh side panel (resetting leftover panel state) and returns the fake webview
// panel and its message listener.
async function mountSidePanel(
  actionContext: ActionContext,
  extensionContext: vscode.ExtensionContext = createMockContext(),
  shownPanel?: Panel,
): Promise<{
  panel: ReturnType<typeof createFakeWebviewPanel>["panel"]
  listener: (message: unknown) => Promise<void>
}> {
  TmcPanel.sidePanel?.dispose()
  TmcPanel.sidePanel = undefined

  const { panel, getMessageListener, sendReady } = createFakeWebviewPanel()
  vi.mocked(vscode.window.createWebviewPanel).mockReturnValue(panel)

  TmcPanel.renderSide(extensionContext, actionContext, shownPanel ?? helpPanel())
  await sendReady()
  const listener = getMessageListener()
  // Drop the mount's `setPanel` so assertions see only the handler's posts.
  vi.mocked(panel.webview.postMessage).mockClear()

  return { panel, listener }
}

/** Stored courses read through `getCourse`, which never announce a change. */
function storedCourses(getCourse: () => ReturnType<UserData["getCourse"]>): UserData {
  return {
    getCourse,
    onDidChangeCourses: new vscode.EventEmitter<void>().event,
  } as unknown as UserData
}

/** The `reply` to request `requestId` among what `panel` was sent. */
function replyTo(panel: vscode.WebviewPanel, requestId: number): unknown {
  return vi
    .mocked(panel.webview.postMessage)
    .mock.calls.map(([message]) => message as { type: string; requestId?: number })
    .find((message) => message.type === "reply" && message.requestId === requestId)
}

suite("TmcPanel initialization guards", () => {
  test("a panel waiting on data is told it is not coming, and nothing else is", async () => {
    // Nothing else answers `requestCourseDetailsData`; silence leaves the panel spinning.
    const actionContext = createDegradedContext()
    const { panel, listener } = await mountSidePanel(actionContext)
    const sourcePanel = {
      id: 5,
      type: "CourseDetails" as const,
      courseId: idOfTmcCourse(42),
    }

    await listener({ type: "requestCourseDetailsData", requestId: 1, sourcePanel })

    expect(replyTo(panel, 1)).toEqual({
      type: "reply",
      target: { id: sourcePanel.id, type: sourcePanel.type },
      requestId: 1,
      outcome: { ok: false, error: notInitialized },
    })
    expectNoNotification(actionContext)
  })

  test("a course that cannot be read is reported to the panel showing it", async () => {
    const actionContext = createMockActionContext({
      startup: { userData: storedCourses(() => Err(new Error("no such course"))) },
    })
    const { panel, listener } = await mountSidePanel(actionContext)
    const sourcePanel = {
      id: 5,
      type: "CourseDetails" as const,
      courseId: idOfTmcCourse(42),
    }

    await listener({ type: "requestCourseDetailsData", requestId: 1, sourcePanel })

    expect(replyTo(panel, 1)).toMatchObject({
      outcome: { ok: false, error: { message: "No such course." } },
    })
  })

  test("a data request that throws is answered with why, and notified nowhere else", async () => {
    const actionContext = createMockActionContext({
      startup: {
        userData: storedCourses(() => {
          throw new Error("storage exploded")
        }),
      },
    })
    const { panel, listener } = await mountSidePanel(actionContext)
    const sourcePanel = {
      id: 5,
      type: "CourseDetails" as const,
      courseId: idOfTmcCourse(42),
    }

    await listener({ type: "requestCourseDetailsData", requestId: 1, sourcePanel })

    expect(replyTo(panel, 1)).toMatchObject({
      outcome: { ok: false, error: { message: "Storage exploded." } },
    })
    expectNoNotification(actionContext)
  })

  test("a request served from stored data is answered without an error", async () => {
    const actionContext = createMockActionContext({
      startup: { userData: storedCourses(() => Ok(courseWith(0))) },
    })
    const { panel, listener } = await mountSidePanel(actionContext)
    const sourcePanel = {
      id: 5,
      type: "CourseDetails" as const,
      courseId: idOfTmcCourse(42),
    }

    await listener({ type: "requestCourseDetailsData", requestId: 7, sourcePanel })

    expect(replyTo(panel, 7)).toEqual({
      type: "reply",
      target: { id: sourcePanel.id, type: sourcePanel.type },
      requestId: 7,
      outcome: { ok: true, value: courseHomeOf(courseWith(0)) },
    })
  })

  test("a click that cannot be served is reported, with a route to the help panel", async () => {
    const actionContext = createDegradedContext()
    const { listener } = await mountSidePanel(actionContext)

    await listener({
      type: "exerciseAction",
      sourcePanel: { id: 1, type: "ExerciseSubmission" },
      actionId: 1,
      action: "runTests",
    })

    expect(actionContext.dialog.reportError).toHaveBeenCalledWith(
      "TestMyCode did not start properly. Restart VS Code and try again.",
      expect.any(InitializationError),
    )
    const [, error] = vi.mocked(actionContext.dialog.reportError).mock.calls[0] as [string, Error]
    expect(presentationFor(error).actions).toEqual([
      { label: "Show Help", command: "tmc.viewInitializationErrorHelp" },
    ])
  })
})

suite("initializationErrorHelpPanel", () => {
  test("lists each failed service, named for the student, with the CLI hint on the tools", () => {
    const actionContext = createDegradedContext({
      failures: {
        userData: new Error("corrupt user data"),
        langs: new Error("langs offline"),
        resources: new Error("disk full"),
      },
    })

    const { topic } = initializationErrorHelpPanel(actionContext, createMockContext())

    expect(topic.kind === "startup" && topic.failures).toEqual([
      {
        service: "a program TestMyCode needs",
        error: "langs offline",
        stack: expect.any(String),
        hint: expect.stringContaining(`${path.sep}cli'`),
      },
      { service: "TestMyCode's files", error: "disk full", stack: expect.any(String) },
      { service: "your saved courses", error: "corrupt user data", stack: expect.any(String) },
    ])
  })

  test("shows the real CLI folder, not its redacted form", () => {
    const extensionContext = createMockContext()
    const folder = path.join(extensionContext.globalStorageUri.fsPath, "cli")

    const panel = initializationErrorHelpPanel(createMockActionContext(), extensionContext)

    expect(panel.cliFolder).toBe(folder)
    expect(panel.topic.kind === "general" && panel.topic.hint).toContain(`'${folder}'`)
    expect(JSON.stringify(panel)).not.toContain("<extension storage>")
  })

  test("after a ready startup, says what to try when the tools fail", () => {
    const { topic } = initializationErrorHelpPanel(createMockActionContext(), createMockContext())

    expect(topic).toEqual({
      kind: "general",
      hint: expect.stringMatching(/Antivirus.*allowing the folder '.*cli'/s),
    })
  })

  test("leads the hint for a damaged CLI with the file, then the network advice", () => {
    const actionContext = createDegradedContext({
      failures: {
        langs: new CliVerificationError(
          "/storage/cli/tmc-langs-cli",
          new Error("fetch failed"),
          "",
        ),
      },
    })

    const { topic } = initializationErrorHelpPanel(actionContext, createMockContext())
    const [failure] = topic.kind === "startup" ? topic.failures : []

    expect(failure?.hint).toMatch(/^Restarting downloads the damaged file again/)
    expect(failure?.hint).toContain("proxy, firewall or antivirus")
  })

  test("passes on the migration log a failed migration carries", () => {
    const actionContext = createDegradedContext({
      failures: {
        userData: new StoredDataMigrationError("unreadable courses", "3.5.5 -> 4.0.0: failed"),
      },
    })

    const { topic } = initializationErrorHelpPanel(actionContext, createMockContext())

    expect(topic.kind === "startup" && topic.failures[0]).toMatchObject({
      service: "your saved courses",
      details: "3.5.5 -> 4.0.0: failed",
    })
  })

  test("folds a failure's cause into the message", () => {
    const actionContext = createDegradedContext({
      failures: { langs: new Error("langs offline", { cause: "network unreachable" }) },
    })

    const { topic } = initializationErrorHelpPanel(actionContext, createMockContext())

    expect(topic.kind === "startup" && topic.failures[0]).toMatchObject({
      error: "langs offline: network unreachable",
    })
  })
})

// The view's own content is `buildCourseHomeView`'s to test; these tests follow where it goes.
vi.mock("../../ui/courseHome", () => ({
  buildCourseHomeView: (
    actionContext: { startup: { userData: UserData } },
    courseId: CourseIdentifier,
  ) => {
    const course = actionContext.startup.userData.getCourse(courseId)
    return course.ok ? Ok(courseHomeOf(course.val)) : course
  },
}))

// The course refresh calls these through its own module rather than the index.
const courseRefreshSteps = vi.hoisted(() => ({
  refreshLocalExercises: vi.fn(),
  updateCourse: vi.fn(),
}))
vi.mock("../../actions/updateCourse", () => ({ updateCourse: courseRefreshSteps.updateCourse }))
vi.mock("../../actions/refreshLocalExercises", () => ({
  refreshLocalExercises: courseRefreshSteps.refreshLocalExercises,
}))
vi.mock("../../actions", async () => ({
  ...(await vi.importActual<object>("../../actions/refreshCourse")),
  ...courseRefreshSteps,
  downloadAndOpenExercises: vi.fn(),
  keepWaitingForGrading: vi.fn(),
  pasteExercise: vi.fn(),
  sendSubmissionFeedback: vi.fn(),
}))

/** The actions the handlers call, each succeeding, plus the command-running `openWorkspace`. */
function stubHandlers(): {
  keepWaitingForGrading: ReturnType<typeof vi.fn>
  openWorkspace: ReturnType<typeof vi.fn>
  pasteExercise: ReturnType<typeof vi.fn>
  refreshLocalExercises: ReturnType<typeof vi.fn>
  sendSubmissionFeedback: ReturnType<typeof vi.fn>
  updateCourse: ReturnType<typeof vi.fn>
} {
  const openWorkspace = vi.spyOn(vscode.commands, "executeCommand").mockResolvedValue(undefined)
  onTestFinished(() => openWorkspace.mockRestore())
  return {
    keepWaitingForGrading: vi
      .mocked(actions.keepWaitingForGrading)
      .mockReset()
      .mockResolvedValue(Ok({ warnings: [] })),
    openWorkspace,
    pasteExercise: vi
      .mocked(actions.pasteExercise)
      .mockReset()
      .mockResolvedValue(Ok({ link: "link", isReused: false })),
    refreshLocalExercises: vi
      .mocked(actions.refreshLocalExercises)
      .mockReset()
      .mockResolvedValue(Ok.EMPTY),
    sendSubmissionFeedback: vi
      .mocked(actions.sendSubmissionFeedback)
      .mockReset()
      .mockResolvedValue(Ok.EMPTY),
    updateCourse: vi
      .mocked(actions.updateCourse)
      .mockReset()
      .mockResolvedValue(Ok({ isUpdated: true, warnings: [] })),
  }
}

/** Mounts the submission of `python-course`'s `loops` and asks it to paste the exercise. */
async function paste(
  actionContext: ActionContext,
  backend: BackendKind = "tmc",
): Promise<{ panel: vscode.WebviewPanel; shown: Panel }> {
  const shown: Panel = {
    ...exerciseSubmissionPanel(),
    exerciseId: backend === "tmc" ? idOfTmcExercise(7) : idOfMoocExercise("loops-uuid"),
    backend,
    exerciseName: "loops",
  }
  const { panel, listener } = await mountSidePanel(actionContext, createMockContext(), shown)
  await listener({ type: "pasteExercise", requestId: 1, sourcePanel: targetOf(shown) })
  return { panel, shown }
}

suite("TmcPanel handler dispatch", () => {
  test("reports a handler that rejects instead of dropping it", async () => {
    // The webview host discards listener rejections; nothing else would tell the user.
    const handlers = stubHandlers()
    handlers.openWorkspace.mockRejectedValue(new Error("handler exploded"))
    const shown = { ...exerciseSubmissionPanel(), exerciseId: idOfTmcExercise(7) }
    const actionContext = createMockActionContext({
      startup: {
        userData: storedCourses(() => Ok(courseWith(0))),
        workspaceManager: {
          getExercise: () => ({ uri: vscode.Uri.file("/exercises/loops") }),
        } as unknown as WorkspaceManager,
      },
    })
    const { panel, listener } = await mountSidePanel(actionContext, createMockContext(), shown)

    await listener({
      type: "exerciseAction",
      actionId: 1,
      sourcePanel: targetOf(shown),
      action: "runTests",
    })

    // The screen that asked is on screen, so the failure shows there.
    expect(postedMessages(panel)).toContainEqual(
      expect.objectContaining({
        type: "operationFailed",
        failure: expect.objectContaining({
          title: "That did not work. Try again.",
          error: expect.objectContaining({ message: "Handler exploded." }),
        }),
      }),
    )
  })

  test("a course refresh rescans the exercises on disk", async () => {
    const handlers = stubHandlers()
    const actionContext = courseDetailsContext()
    const { listener, shown } = await mountCourseDetails(actionContext)

    await listener(refreshRequest(shown))

    expect(handlers.refreshLocalExercises).toHaveBeenCalledWith(actionContext)
  })

  test("a course action acts on the course the host shows", async () => {
    const handlers = stubHandlers()
    const actionContext = courseDetailsContext()
    const { listener, shown } = await mountCourseDetails(actionContext)

    await listener({
      type: "courseAction",
      sourcePanel: { id: shown.id, type: shown.type },
      actionId: 1,
      action: "switchCourseWorkspace",
    })
    await listener({
      type: "courseAction",
      sourcePanel: { id: shown.id, type: shown.type },
      actionId: 1,
      action: "revealInCoursesView",
    })
    await listener({
      type: "courseAction",
      sourcePanel: { id: 9999, type: "CourseDetails" },
      actionId: 2,
      action: "switchCourseWorkspace",
    })

    expect(handlers.openWorkspace.mock.calls).toEqual([["tmc.switchWorkspace"]])
    expect(actionContext.coursesTree.revealCourse).toHaveBeenCalledExactlyOnceWith(
      idOfTmcCourse(42),
    )
  })

  test("tells the screen each course action ended, whether it ran, failed or was ignored", async () => {
    const handlers = stubHandlers()
    handlers.openWorkspace.mockRejectedValue(new Error("handler exploded"))
    const actionContext = courseDetailsContext()
    const { panel, listener, shown } = await mountCourseDetails(actionContext)
    const source = { id: shown.id, type: shown.type }

    await listener({
      type: "courseAction",
      sourcePanel: source,
      actionId: 1,
      action: "switchCourseWorkspace",
    })
    await listener({
      type: "courseExerciseAction",
      sourcePanel: source,
      actionId: 2,
      exerciseId: idOfTmcExercise(9999),
      action: "open",
    })

    const settled = vi
      .mocked(panel.webview.postMessage)
      .mock.calls.map(([message]) => message)
      .filter((message) => message.type === "actionSettled")
    expect(settled).toEqual([
      { type: "actionSettled", target: source, actionId: 1 },
      { type: "actionSettled", target: source, actionId: 2 },
    ])
  })

  test("a course notice finds the course online, or removes the course", async () => {
    const handlers = stubHandlers()
    const openExternal = stubOpenExternal()
    let course = tmcLocalCourse({ materialUrl: "https://materials.example/python" })
    const actionContext = createMockActionContext({
      startup: { userData: storedCourses(() => Ok(course)) },
    })
    const { listener, shown } = await mountCourseDetails(actionContext)
    const act = (action: string): Promise<void> =>
      listener({
        type: "courseAction",
        sourcePanel: { id: shown.id, type: shown.type },
        actionId: 1,
        action,
      })

    await act("findCourseOnline")
    // A course that no longer exists took its material with it.
    course = tmcLocalCourse({
      materialUrl: "https://materials.example/python",
      accessLoss: { reason: "notFound", checkedAt: 0 },
    })
    await act("findCourseOnline")
    await act("removeCourse")

    expect(openExternal.mock.calls.map(([uri]) => (uri as vscode.Uri).authority)).toEqual([
      "materials.example",
      new URL(TMC_BACKEND_URL).host,
    ])
    expect(handlers.openWorkspace).toHaveBeenCalledExactlyOnceWith(
      "tmc.removeCourse",
      idOfTmcCourse(42),
    )
  })

  test("a paste link goes back to the panel that asked for it", async () => {
    const handlers = stubHandlers()

    const { panel, shown } = await paste(createMockActionContext())

    expect(handlers.pasteExercise).toHaveBeenCalledWith(expect.anything(), idOfTmcExercise(7))
    expect(replyTo(panel, 1)).toEqual({
      type: "reply",
      target: targetOf(shown),
      requestId: 1,
      outcome: { ok: true, value: { link: "link", isReused: false } },
    })
  })

  test("a paste refused for pasting too often tells the panel why", async () => {
    const handlers = stubHandlers()
    handlers.pasteExercise.mockResolvedValue(
      Err(new RateLimitedError("You have sent this exercise for help too many times recently.")),
    )

    const { panel } = await paste(createMockActionContext())

    expect(replyTo(panel, 1)).toMatchObject({
      outcome: {
        ok: false,
        error: { message: "You have sent this exercise for help too many times recently." },
      },
    })
  })

  test("pastes the exercise the host shows, and nothing a stale panel names", async () => {
    const handlers = stubHandlers()
    const shown = exerciseSubmissionPanel()
    const { panel, listener } = await mountSidePanel(
      createMockActionContext(),
      createMockContext(),
      shown,
    )

    await listener({
      type: "pasteExercise",
      requestId: 1,
      sourcePanel: { id: 9999, type: "ExerciseSubmission" },
    })

    expect(handlers.pasteExercise).not.toHaveBeenCalled()
    expect(replyTo(panel, 1)).toMatchObject({ outcome: { ok: false } })
  })

  test("an exercise action runs its command on the exercise the host shows", async () => {
    const handlers = stubHandlers()
    const shown = { ...exerciseSubmissionPanel(), exerciseId: idOfTmcExercise(7) }
    const exerciseUri = vscode.Uri.file("/exercises/loops")
    const actionContext = createMockActionContext({
      startup: {
        workspaceManager: {
          getExercise: (id: unknown) =>
            JSON.stringify(id) === JSON.stringify(idOfTmcExercise(7))
              ? { uri: exerciseUri }
              : undefined,
        } as unknown as WorkspaceManager,
      },
    })
    const { listener } = await mountSidePanel(actionContext, createMockContext(), shown)

    await listener({
      type: "exerciseAction",
      actionId: 1,
      sourcePanel: targetOf(shown),
      action: "submit",
    })
    await listener({
      type: "exerciseAction",
      actionId: 1,
      sourcePanel: targetOf(shown),
      action: "openNextExercise",
    })
    await listener({
      type: "exerciseAction",
      actionId: 1,
      sourcePanel: { id: 9999, type: "ExerciseSubmission" },
      action: "runTests",
    })

    expect(handlers.openWorkspace.mock.calls).toEqual([
      ["tmc.submitExercise", exerciseUri],
      ["tmc.openNextExercise", exerciseUri],
    ])
    expectNoNotification(actionContext)
  })

  test("Show Full Test Output reveals VS Code's Test Results view", async () => {
    const handlers = stubHandlers()
    const shown = { ...exerciseSubmissionPanel(), exerciseId: idOfTmcExercise(7) }
    const { listener } = await mountSidePanel(createMockActionContext(), createMockContext(), shown)

    await listener({
      type: "exerciseAction",
      actionId: 1,
      sourcePanel: targetOf(shown),
      action: "showTestOutput",
    })

    expect(handlers.openWorkspace.mock.calls).toEqual([["testing.showMostRecentOutput"]])
  })

  test("Log In to Submit logs in first, then submits the exercise the host shows", async () => {
    const handlers = stubHandlers()
    handlers.openWorkspace.mockResolvedValue("loggedIn")
    const shown = { ...exerciseSubmissionPanel(), exerciseId: idOfTmcExercise(7) }
    const exerciseUri = vscode.Uri.file("/exercises/loops")
    const actionContext = createMockActionContext({
      loggedIn: false,
      startup: {
        workspaceManager: {
          getExercise: () => ({ uri: exerciseUri }),
        } as unknown as WorkspaceManager,
      },
    })
    const { listener } = await mountSidePanel(actionContext, createMockContext(), shown)

    await listener({
      type: "exerciseAction",
      actionId: 1,
      sourcePanel: targetOf(shown),
      action: "logInToSubmit",
    })

    expect(handlers.openWorkspace.mock.calls).toEqual([
      ["tmc.showMoocLogin"],
      ["tmc.submitExercise", exerciseUri],
    ])
  })

  test("an exercise action on an exercise gone from disk says so in the screen", async () => {
    stubHandlers()
    const shown = exerciseSubmissionPanel()
    const actionContext = createMockActionContext()
    const { panel, listener } = await mountSidePanel(actionContext, createMockContext(), shown)

    await listener({
      type: "exerciseAction",
      actionId: 1,
      sourcePanel: targetOf(shown),
      action: "runTests",
    })

    expect(postedMessages(panel)).toEqual([
      {
        type: "operationFailed",
        target: targetOf(shown),
        failure: {
          serial: expect.any(Number),
          tone: "error",
          operation: "This exercise is no longer downloaded.",
          error: { message: "This exercise is no longer downloaded." },
        },
      },
      { type: "actionSettled", target: targetOf(shown), actionId: 1 },
    ])
    expectNoNotification(actionContext)
  })

  test("a failure in a hidden screen is notified, and shown once the screen is back", async () => {
    stubHandlers()
    TmcPanel.sidePanel?.dispose()
    const fake = createFakeWebviewPanel()
    vi.mocked(vscode.window.createWebviewPanel).mockReturnValue(fake.panel)
    const shown = exerciseSubmissionPanel()
    const actionContext = createMockActionContext()
    TmcPanel.renderSide(createMockContext(), actionContext, shown)
    await fake.sendReady()
    fake.hide()

    await fake.getMessageListener()({
      type: "exerciseAction",
      actionId: 1,
      sourcePanel: targetOf(shown),
      action: "runTests",
    })

    expect(actionContext.dialog.errorNotification).toHaveBeenCalledWith(
      "This exercise is no longer downloaded.",
      expect.any(Error),
    )
    vi.mocked(fake.panel.webview.postMessage).mockClear()
    await fake.reveal()
    expect(postedMessages(fake.panel)).toContainEqual(
      expect.objectContaining({
        type: "operationFailed",
        failure: expect.objectContaining({
          error: { message: "This exercise is no longer downloaded." },
        }),
      }),
    )
  })

  test("Open Exercise downloads the shown exercise into its course, then shows its file", async () => {
    stubHandlers()
    const download = vi
      .mocked(actions.downloadAndOpenExercises)
      .mockReset()
      .mockResolvedValue(Ok({ ids: [], exceededOpenLimit: undefined, warnings: [] }))
    const shown = { ...exerciseSubmissionPanel(), exerciseId: idOfTmcExercise(7) }
    const course = tmcLocalCourse({ id: 3 })
    const actionContext = createMockActionContext({
      startup: {
        userData: {
          getExercise: () => Ok({ course }),
          onDidChangeCourses: () => new vscode.Disposable(() => {}),
        } as unknown as UserData,
      },
    })
    const { listener } = await mountSidePanel(actionContext, createMockContext(), shown)

    await listener({
      type: "exerciseAction",
      actionId: 1,
      sourcePanel: targetOf(shown),
      action: "openExercise",
    })

    expect(download).toHaveBeenCalledExactlyOnceWith(
      actionContext,
      [idOfTmcExercise(7)],
      idOfTmcCourse(3),
      "coursesView",
      expect.any(Function),
    )
  })

  test("Next keeps the submission result until the next exercise is open", async () => {
    const handlers = stubHandlers()
    const shown = { ...exerciseSubmissionPanel(), exerciseId: idOfTmcExercise(7) }
    const actionContext = createMockActionContext({
      startup: {
        workspaceManager: {
          getExercise: () => ({ uri: vscode.Uri.file("/exercises/loops") }),
        } as unknown as WorkspaceManager,
      },
    })
    const { panel, listener } = await mountSidePanel(actionContext, createMockContext(), shown)
    let isOpenWhileOpening: boolean | undefined
    handlers.openWorkspace.mockImplementation(async () => {
      isOpenWhileOpening = vi.mocked(panel.dispose).mock.calls.length === 0
    })

    await listener({
      type: "exerciseAction",
      actionId: 1,
      sourcePanel: targetOf(shown),
      action: "openNextExercise",
    })

    expect(isOpenWhileOpening).toBe(true)
    expect(panel.dispose).toHaveBeenCalled()
  })

  test("Run Tests and Submit Again keep the submission result open", async () => {
    stubHandlers()
    const shown = { ...exerciseSubmissionPanel(), exerciseId: idOfTmcExercise(7) }
    const actionContext = createMockActionContext({
      startup: {
        workspaceManager: {
          getExercise: () => ({ uri: vscode.Uri.file("/exercises/loops") }),
        } as unknown as WorkspaceManager,
      },
    })
    const { panel, listener } = await mountSidePanel(actionContext, createMockContext(), shown)

    await listener({
      type: "exerciseAction",
      actionId: 1,
      sourcePanel: targetOf(shown),
      action: "runTests",
    })
    await listener({
      type: "exerciseAction",
      actionId: 1,
      sourcePanel: targetOf(shown),
      action: "submit",
    })

    expect(panel.dispose).not.toHaveBeenCalled()
  })

  test("a mooc course's exercise is pasted through the mooc backend", async () => {
    const handlers = stubHandlers()

    await paste(createMockActionContext(), "mooc")

    expect(handlers.pasteExercise).toHaveBeenCalledWith(
      expect.anything(),
      idOfMoocExercise("loops-uuid"),
    )
  })

  test("a busy paste is answered in the panel alone, with the busy notice", async () => {
    const handlers = stubHandlers()
    handlers.pasteExercise.mockResolvedValue(
      Err(new BottleneckError("A paste is already running.")),
    )
    const actionContext = createMockActionContext()

    const { panel } = await paste(actionContext)

    expect(replyTo(panel, 1)).toMatchObject({
      outcome: { ok: false, error: { message: "A paste is already running." } },
    })
    expectNoNotification(actionContext)
  })

  test("a paste that throws still answers the waiting panel, and nothing else", async () => {
    const handlers = stubHandlers()
    handlers.pasteExercise.mockRejectedValue(new Error("paste exploded"))
    const actionContext = createMockActionContext()

    const { panel } = await paste(actionContext)

    expect(replyTo(panel, 1)).toMatchObject({
      outcome: { ok: false, error: { message: "Paste exploded." } },
    })
    expectNoNotification(actionContext)
  })

  test("a failed paste is reported in the panel, and not also as a notification", async () => {
    // The asking panel renders the failure itself; a toast would report it twice.
    const handlers = stubHandlers()
    handlers.pasteExercise.mockResolvedValue(Err(new Error("paste service is down")))
    const actionContext = createMockActionContext()

    const { panel } = await paste(actionContext)

    expect(replyTo(panel, 1)).toMatchObject({
      outcome: { ok: false, error: { message: "Paste service is down." } },
    })
    expect(actionContext.dialog.reportError).not.toHaveBeenCalled()
    expect(actionContext.dialog.errorNotification).not.toHaveBeenCalled()
  })
})

function expectNoNotification(actionContext: ActionContext): void {
  expect(actionContext.dialog.reportError).not.toHaveBeenCalled()
  expect(actionContext.dialog.errorNotification).not.toHaveBeenCalled()
  expect(actionContext.dialog.notification).not.toHaveBeenCalled()
}

suite("TmcPanel reports a handler's failure once", () => {
  test("for refreshCourseDetails, in the panel that asked", async () => {
    const handlers = stubHandlers()
    handlers.updateCourse.mockResolvedValue(Err(new Error("tmc-langs crashed")))
    const actionContext = courseDetailsContext()
    const { panel, listener, shown } = await mountCourseDetails(actionContext)

    await listener(refreshRequest(shown))

    expectNoNotification(actionContext)
    expect(replyTo(panel, 1)).toEqual({
      type: "reply",
      target: { id: shown.id, type: "CourseDetails" },
      requestId: 1,
      outcome: {
        ok: false,
        error: { message: "tmc-langs crashed.", detailsId: expect.any(String) },
      },
    })
  })
})

// A webview mounted before a failed (or since-degraded) activation can still post any
// of these messages; each must be answered rather than silently dropped.
suite("TmcPanel handler dispatch, degraded startup", () => {
  test("refreshCourseDetails tells the waiting panel why, and re-renders nothing", async () => {
    const handlers = stubHandlers()
    const actionContext = createDegradedContext()
    const { panel, listener, shown } = await mountCourseDetails(actionContext)

    await listener(refreshRequest(shown))

    expect(handlers.updateCourse).not.toHaveBeenCalled()
    expect(handlers.refreshLocalExercises).not.toHaveBeenCalled()
    expectNoNotification(actionContext)
    expect(replyTo(panel, 1)).toMatchObject({
      outcome: { ok: false, error: notInitialized },
    })
    expect(panel.webview.postMessage).not.toHaveBeenCalledWith(
      expect.objectContaining({ type: "setPanel" }),
    )
  })

  test("a course action still tells the screen it ended", async () => {
    stubHandlers()
    const actionContext = createDegradedContext()
    const { panel, listener, shown } = await mountCourseDetails(actionContext)
    const source = { id: shown.id, type: shown.type }

    await listener({
      type: "courseAction",
      sourcePanel: source,
      actionId: 3,
      action: "removeCourse",
    })

    expect(panel.webview.postMessage).toHaveBeenCalledWith({
      type: "actionSettled",
      target: source,
      actionId: 3,
    })
  })

  test("pasteExercise answers the waiting panel, and nothing else", async () => {
    const handlers = stubHandlers()
    const actionContext = createDegradedContext()
    const shown = exerciseSubmissionPanel()
    const { panel, listener } = await mountSidePanel(actionContext, createMockContext(), shown)

    await listener({ type: "pasteExercise", requestId: 1, sourcePanel: targetOf(shown) })

    expect(handlers.pasteExercise).not.toHaveBeenCalled()
    expectNoNotification(actionContext)
    expect(replyTo(panel, 1)).toEqual({
      type: "reply",
      target: targetOf(shown),
      requestId: 1,
      outcome: { ok: false, error: notInitialized },
    })
  })
})

// Webview messages are the extension's one untrusted input; nothing downstream re-checks.
async function drive(message: unknown): Promise<{
  handlers: ReturnType<typeof stubHandlers>
  posted: ReturnType<typeof vi.fn>
}> {
  const handlers = stubHandlers()
  const actionContext = createMockActionContext({
    startup: { userData: storedCourses(() => Ok(courseWith(0))) },
  })
  const { panel, listener } = await mountSidePanel(actionContext)
  await listener(message)
  return { handlers, posted: vi.mocked(panel.webview.postMessage) }
}

suite("TmcPanel inbound message guard", () => {
  const courseId = idOfTmcCourse(42)

  test("ignores a message whose type it does not know", async () => {
    const { handlers, posted } = await drive({ type: "notAKnownMessage", courseId })

    expect(handlers.openWorkspace).not.toHaveBeenCalled()
    expect(posted).not.toHaveBeenCalled()
  })

  test("ignores a known message that is missing a required field", async () => {
    const { handlers, posted } = await drive({ type: "runCommand" })

    expect(handlers.openWorkspace).not.toHaveBeenCalled()
    expect(posted).not.toHaveBeenCalled()
  })

  test("acts on the same message once it carries the field", async () => {
    const { handlers } = await drive({ type: "runCommand", command: "tmc.logs" })

    expect(handlers.openWorkspace).toHaveBeenCalledWith("tmc.logs")
  })
})

suite("TmcPanel webview-supplied paths and links", () => {
  test("opens the workspace of the course the host shows, by its id", async () => {
    // The slug becomes a `.code-workspace` path, so a webview-chosen name must never reach it.
    const handlers = stubHandlers()
    const { listener, shown } = await mountCourseDetails(courseDetailsContext())

    await listener({
      type: "courseAction",
      sourcePanel: { id: shown.id, type: shown.type },
      actionId: 1,
      action: "openCourseWorkspace",
    })

    expect(handlers.openWorkspace).toHaveBeenCalledExactlyOnceWith(
      "tmc.openCourseWorkspace",
      idOfTmcCourse(42),
    )
  })

  test("opens an https link the webview asks for", async () => {
    const openExternal = stubOpenExternal()
    const { listener } = await mountSidePanel(createMockActionContext())

    await listener({ type: "openLinkInBrowser", url: "https://tmc.mooc.fi/paste/abc" })

    expect(openExternal).toHaveBeenCalledWith(
      expect.objectContaining({ scheme: "https", authority: "tmc.mooc.fi" }),
    )
  })

  test("refuses a link that is not http or https", async () => {
    // `Uri.parse` invents a `file` scheme for scheme-less input, which would open a local path.
    const openExternal = stubOpenExternal()
    const { listener } = await mountSidePanel(createMockActionContext())

    await listener({ type: "openLinkInBrowser", url: "file:///etc/passwd" })

    expect(openExternal).not.toHaveBeenCalled()
  })
})

suite("TmcPanel ready handshake", () => {
  test("resends the last rendered panel", async () => {
    const actionContext = createMockActionContext()
    const { panel, listener } = await mountSidePanel(actionContext)

    await listener({ type: "ready" })

    expect(panel.webview.postMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "setPanel",
        panel: expect.objectContaining({ type: "ErrorHelp" }),
      }),
    )
  })

  test("resends whichever panel was rendered last, not the one mounted with", async () => {
    // A reload resends `_route`, so every render path has to keep it current.
    const actionContext = createMockActionContext()
    const { panel, listener } = await mountSidePanel(actionContext)

    TmcPanel.renderSide(createMockContext(), actionContext, {
      id: nextPanelId(),
      type: "CourseDetails",
      courseId: makeTmcKind({ courseId: 1 }),
    })
    vi.mocked(panel.webview.postMessage).mockClear()
    await listener({ type: "ready" })

    const setPanels = vi
      .mocked(panel.webview.postMessage)
      .mock.calls.map(([message]) => message as { type: string; panel?: { type: string } })
      .filter((message) => message.type === "setPanel")
    expect(setPanels).toHaveLength(1)
    expect(setPanels[0]?.panel?.type).toBe("CourseDetails")
  })

  test("replays a buffered message for the current panel, after the panel itself", async () => {
    const { panel, listener, shown } = await mountCourseDetails(createMockActionContext())

    postToSidePanel(courseDataFor(shown))
    vi.mocked(panel.webview.postMessage).mockClear()

    await listener({ type: "ready" })

    const types = vi
      .mocked(panel.webview.postMessage)
      .mock.calls.map(([message]) => (message as { type: string }).type)
    expect(types).toEqual(["setPanel", "setCourseHomeView"])
  })

  test("does not replay a message aimed at a panel that is no longer shown", async () => {
    const { panel, listener } = await mountCourseDetails(createMockActionContext())

    // an id never rendered here; buffering it would resend it to a panel that cannot read it
    postToSidePanel(courseDataFor({ id: 9999 }))
    vi.mocked(panel.webview.postMessage).mockClear()

    await listener({ type: "ready" })

    const types = vi
      .mocked(panel.webview.postMessage)
      .mock.calls.map(([message]) => (message as { type: string }).type)
    expect(types).toEqual(["setPanel"])
  })

  test("rendering a new panel drops the previous panel's buffered messages", async () => {
    const actionContext = createMockActionContext()
    const { panel, listener, shown } = await mountCourseDetails(actionContext)

    postToSidePanel(courseDataFor(shown))
    TmcPanel.renderSide(createMockContext(), actionContext, {
      id: nextPanelId(),
      type: "CourseDetails",
      courseId: makeTmcKind({ courseId: 1 }),
    })
    vi.mocked(panel.webview.postMessage).mockClear()

    await listener({ type: "ready" })

    const types = vi
      .mocked(panel.webview.postMessage)
      .mock.calls.map(([message]) => (message as { type: string }).type)
    expect(types).toEqual(["setPanel"])
  })

  test("renders a new panel once, when its document says it is ready", async () => {
    resetPanels()
    const { panel, sendReady } = createFakeWebviewPanel()
    vi.mocked(vscode.window.createWebviewPanel).mockReturnValue(panel)
    const courseDetails = {
      id: nextPanelId(),
      type: "CourseDetails" as const,
      courseId: idOfTmcCourse(42),
    }
    renderSidePanel(courseDetails)
    postToSidePanel(courseDataFor(courseDetails))

    expect(panel.webview.postMessage).not.toHaveBeenCalled()

    await sendReady()

    const types = vi
      .mocked(panel.webview.postMessage)
      .mock.calls.map(([message]) => (message as { type: string }).type)
    expect(types).toEqual(["setPanel", "setCourseHomeView"])
  })

  test("a webview that has rendered nothing gets nothing resent", async () => {
    const actionContext = createMockActionContext()
    const { panel, listener } = await mountSidePanel(actionContext)
    ;(TmcPanel.sidePanel as unknown as { _route: undefined })._route = undefined

    await listener({ type: "ready" })

    expect(panel.webview.postMessage).not.toHaveBeenCalled()
  })
})

/**
 * A context whose submitted exercise is on disk and in its course, so the submission views
 * reach the panel as they were built; `changed` fires the host's exercise and course events.
 */
function submissionContext(
  exercise?: { isOnDisk: boolean; isInCourse: boolean },
  changed = new vscode.EventEmitter<undefined>(),
): ActionContext {
  const state = exercise ?? { isOnDisk: true, isInCourse: true }
  return createMockActionContext({
    startup: {
      workspaceManager: {
        getExercise: () => (state.isOnDisk ? {} : undefined),
        onDidChangeExercises: changed.event,
      } as unknown as WorkspaceManager,
      userData: {
        getExercise: () => (state.isInCourse ? Ok({}) : Err(new Error("No stored exercise"))),
        onDidChangeCourses: changed.event,
      } as unknown as UserData,
    },
  })
}

/** Posts `message` to the side panel the way the host's handlers do. */
function postToSidePanel(message: PanelMessage): void {
  const sidePanel = TmcPanel.sidePanel as unknown as { _postMessage: (m: PanelMessage) => void }
  sidePanel._postMessage(message)
}

/** Shows `panel` a submission view headed `headline`, as a submit action does. */
function showSubmissionView(panel: ExerciseSubmissionPanel, headline: string): void {
  const subscription = TmcPanel.showSubmissionViews(createMockContext(), submissionContext())
  submissionViews.update({
    panel,
    view: submissionViewFor(panel, headline).view,
    shouldReopen: false,
  })
  subscription.dispose()
}

/** A `submissionView` for `panel` whose headline is `headline`. */
function submissionViewFor(
  panel: { id: number },
  headline: string,
): Extract<PanelMessage, { type: "submissionView" }> {
  return {
    type: "submissionView",
    target: { id: panel.id, type: "ExerciseSubmission" },
    view: {
      phase: "grading",
      headline,
      tone: "progress",
      progressSteps: [],
      testCases: [],
      canKeepWaiting: false,
      canPaste: false,
    },
  }
}

function mountHideable(route: Panel): ReturnType<typeof createFakeWebviewPanel> {
  const fake = createFakeWebviewPanel()
  const createWebviewPanel = vi.mocked(vscode.window.createWebviewPanel)
  createWebviewPanel.mockClear()
  createWebviewPanel.mockReturnValue(fake.panel)
  renderSidePanel(route)
  return fake
}

suite("TmcPanel hidden webviews", () => {
  beforeEach(resetPanels)
  afterEach(resetPanels)

  test("tells whether either panel's screen is in sight", async () => {
    expect(TmcPanel.isAnyScreenVisible()).toBe(false)
    const { hide, reveal } = mountHideable(exerciseSubmissionPanel())
    expect(TmcPanel.isAnyScreenVisible()).toBe(true)

    hide()
    expect(TmcPanel.isAnyScreenVisible()).toBe(false)
    await reveal()
    expect(TmcPanel.isAnyScreenVisible()).toBe(true)
  })

  test("keeps a hidden side panel's document alive, so its replies still arrive", () => {
    mountHideable(exerciseSubmissionPanel())

    expect(vi.mocked(vscode.window.createWebviewPanel).mock.calls[0]?.[3]).toHaveProperty(
      "retainContextWhenHidden",
      true,
    )
  })

  test("keeps the main panel's document alive while hidden", () => {
    const createWebviewPanel = vi.mocked(vscode.window.createWebviewPanel)
    createWebviewPanel.mockClear()
    createWebviewPanel.mockReturnValue(createFakeWebviewPanel({ isRetainedWhenHidden: true }).panel)

    renderMainPanel({ id: nextPanelId(), type: "CourseDetails", courseId: idOfTmcCourse(42) })

    expect(createWebviewPanel.mock.calls[0]?.[3]).toHaveProperty("retainContextWhenHidden", true)
  })

  test("posts nothing while hidden, then re-renders the latest submission view on reveal", async () => {
    const shown = exerciseSubmissionPanel()
    const { panel, sendReady, hide, reveal } = mountHideable(shown)
    await sendReady()
    showSubmissionView(shown, "Sending submission…")
    hide()
    vi.mocked(panel.webview.postMessage).mockClear()

    showSubmissionView(shown, "Processing submission…")
    showSubmissionView(shown, "Graded")
    expect(panel.webview.postMessage).not.toHaveBeenCalled()

    await reveal()

    expect(postedMessages(panel)).toEqual([
      expect.objectContaining({
        type: "setPanel",
        panel: expect.objectContaining({ id: shown.id }),
      }),
      submissionViewFor(shown, "Graded"),
    ])
  })

  test("drops the reply to a request its hidden document made", async () => {
    const copied = Promise.withResolvers<void>()
    const writeText = vi.fn(() => copied.promise)
    Object.assign(vscode.env, { clipboard: { writeText } })
    const shown = exerciseSubmissionPanel()
    const { panel, sendReady, getMessageListener, hide, reveal } = mountHideable(shown)
    await sendReady()
    const copy = getMessageListener()({
      type: "copyToClipboard",
      requestId: 7,
      sourcePanel: targetOf(shown),
      text: "stack trace",
    })
    hide()
    vi.mocked(panel.webview.postMessage).mockClear()

    copied.resolve()
    await copy
    expect(panel.webview.postMessage).not.toHaveBeenCalled()
    await reveal()

    expect(replyTo(panel, 7)).toBeUndefined()
    expect(postedMessages(panel).map(({ type }) => type)).toEqual(["setPanel"])
  })

  test("re-renders Course Details with the course it last had", async () => {
    const shown = {
      id: nextPanelId(),
      type: "CourseDetails" as const,
      courseId: idOfTmcCourse(42),
    }
    const { panel, sendReady, hide, reveal } = mountHideable(shown)
    await sendReady()
    hide()
    postToSidePanel(courseDataFor(shown))
    vi.mocked(panel.webview.postMessage).mockClear()

    await reveal()

    expect(postedMessages(panel)).toEqual([
      expect.objectContaining({ type: "setPanel", panel: shown }),
      courseDataFor(shown),
    ])
  })
})

/** The fake that the next panel created gets. */
function nextFakePanel(): ReturnType<typeof createFakeWebviewPanel> {
  const fake = createFakeWebviewPanel()
  vi.mocked(vscode.window.createWebviewPanel).mockReturnValueOnce(fake.panel)
  return fake
}

suite("TmcPanel webviews that never say ready", () => {
  beforeEach(() => {
    vi.useFakeTimers()
    resetPanels()
  })
  afterEach(() => {
    resetPanels()
    vi.useRealTimers()
  })

  test("a shown screen that stays blank is replaced, and the replacement resends it", async () => {
    const shown = exerciseSubmissionPanel()
    const stuck = nextFakePanel()
    renderSidePanel(shown)
    postToSidePanel(submissionViewFor(shown, "Graded"))
    const replacement = nextFakePanel()

    vi.advanceTimersByTime(READY_TIMEOUT_MS)
    expect(stuck.dispose).toHaveBeenCalled()
    await replacement.sendReady()

    expect(postedMessages(replacement.panel)).toEqual([
      expect.objectContaining({ type: "setPanel", panel: shown }),
      submissionViewFor(shown, "Graded"),
    ])
  })

  test("a retained screen gets messages while hidden, and is kept when shown again", async () => {
    const fake = createFakeWebviewPanel({ isRetainedWhenHidden: true })
    vi.mocked(vscode.window.createWebviewPanel).mockReturnValueOnce(fake.panel)
    renderMainPanel({ id: nextPanelId(), type: "CourseDetails", courseId: idOfTmcCourse(42) })
    await fake.sendReady()
    fake.hide()
    vi.mocked(fake.panel.webview.postMessage).mockClear()

    const next: Panel = { id: nextPanelId(), type: "AddCourse" }
    renderMainPanel(next)
    fake.revealBlank()
    vi.advanceTimersByTime(READY_TIMEOUT_MS)

    expect(postedMessages(fake.panel)).toEqual([{ type: "setPanel", panel: next }])
    expect(fake.dispose).not.toHaveBeenCalled()
  })

  test("a screen revealed blank after being hidden is replaced", async () => {
    const fake = nextFakePanel()
    renderSidePanel(exerciseSubmissionPanel())
    await fake.sendReady()
    fake.hide()
    fake.revealBlank()
    nextFakePanel()

    vi.advanceTimersByTime(READY_TIMEOUT_MS)

    expect(fake.dispose).toHaveBeenCalled()
  })

  test("over a remote connection, a slow screen is given longer before it is replaced", () => {
    Object.defineProperty(vscode.env, "remoteName", { value: "ssh-remote", configurable: true })
    onTestFinished(() => {
      Object.defineProperty(vscode.env, "remoteName", { value: undefined, configurable: true })
    })
    const slow = nextFakePanel()
    renderSidePanel(exerciseSubmissionPanel())
    nextFakePanel()

    vi.advanceTimersByTime(READY_TIMEOUT_MS)
    expect(slow.dispose).not.toHaveBeenCalled()
    vi.advanceTimersByTime(REMOTE_READY_TIMEOUT_MS - READY_TIMEOUT_MS)
    expect(slow.dispose).toHaveBeenCalled()
  })

  test("a screen that said ready, or is hidden, is left alone", async () => {
    const fake = nextFakePanel()
    renderSidePanel(exerciseSubmissionPanel())
    await fake.sendReady()
    vi.advanceTimersByTime(READY_TIMEOUT_MS)
    fake.hide()
    vi.advanceTimersByTime(READY_TIMEOUT_MS)

    expect(fake.dispose).not.toHaveBeenCalled()
  })

  test("a replacement is given all the time it takes", () => {
    nextFakePanel()
    renderSidePanel(exerciseSubmissionPanel())
    const replacement = nextFakePanel()
    vi.advanceTimersByTime(READY_TIMEOUT_MS)

    vi.advanceTimersByTime(READY_TIMEOUT_MS * 3)

    expect(replacement.dispose).not.toHaveBeenCalled()
    expect(TmcPanel.sidePanel).toBeDefined()
  })

  test("replacing a login screen keeps the login going", () => {
    const left = vi.fn()
    const subscription = loginScreens.onDidLeave(left)
    nextFakePanel()
    renderMainPanel({ id: nextPanelId(), type: "Login", isAddingCourse: false })
    nextFakePanel()

    vi.advanceTimersByTime(READY_TIMEOUT_MS)
    subscription.dispose()

    expect(left).not.toHaveBeenCalled()
  })
})

/** A `setCourseHomeView` addressed to `panel`. */
function courseDataFor(panel: { id: number }): PanelMessage {
  return {
    type: "setCourseHomeView",
    target: { id: panel.id, type: "CourseDetails" },
    view: courseHomeOf(courseWith(0)),
  }
}

// A ready context whose stored course 42 the CourseDetails handlers can read.
function courseDetailsContext(): ReturnType<typeof createMockActionContext> {
  return createMockActionContext({
    startup: { userData: storedCourses(() => Ok(courseWith(2))) },
  })
}

async function mountCourseDetails(actionContext: ActionContext): Promise<{
  panel: vscode.WebviewPanel
  listener: (message: unknown) => Promise<void>
  shown: CourseDetailsRoute
}> {
  const shown: CourseDetailsRoute = {
    id: nextPanelId(),
    type: "CourseDetails",
    courseId: idOfTmcCourse(42),
  }
  const { panel, listener } = await mountSidePanel(actionContext, createMockContext(), shown)
  return { panel, listener, shown }
}

type CourseDetailsRoute = Extract<Panel, { type: "CourseDetails" }>

/** A `refreshCourseDetails` request with id 1, from `sourcePanel`. */
function refreshRequest(sourcePanel: { id: number }): {
  type: "refreshCourseDetails"
  requestId: 1
  sourcePanel: object
} {
  return {
    type: "refreshCourseDetails",
    requestId: 1,
    sourcePanel: { id: sourcePanel.id, type: "CourseDetails" },
  }
}

/** The running actions `panel`'s webview was sent. */
function runningActionMessages(panel: vscode.WebviewPanel): unknown[] {
  return vi
    .mocked(panel.webview.postMessage)
    .mock.calls.map(([m]) => m as { type: string })
    .filter(({ type }) => type === "runningActions")
}

/** What `panel`'s webview was sent, besides the running actions every webview is sent. */
function postedMessages(panel: vscode.WebviewPanel): { type: string }[] {
  return vi
    .mocked(panel.webview.postMessage)
    .mock.calls.map(([m]) => m as { type: string })
    .filter(({ type }) => type !== "runningActions")
}

suite("TmcPanel refreshCourseDetails", () => {
  test("refreshes the panel in place, answering with the refreshed course", async () => {
    stubHandlers()
    const actionContext = courseDetailsContext()
    const { panel, listener, shown } = await mountCourseDetails(actionContext)

    await listener(refreshRequest(shown))

    // A new panel id would remount it, losing the student's scroll.
    expect(postedMessages(panel).filter(({ type }) => type === "reply")).toEqual([
      {
        type: "reply",
        target: targetOf(shown),
        requestId: 1,
        outcome: { ok: true, value: courseHomeOf(courseWith(2)) },
      },
    ])
  })

  test("checks the exercises for updates in the course home, skipping the cached answer, without waiting", async () => {
    const { openWorkspace: executeCommand } = stubHandlers()
    executeCommand.mockReturnValue(new Promise(() => {}))
    const actionContext = courseDetailsContext()
    const { panel, listener, shown } = await mountCourseDetails(actionContext)

    await listener(refreshRequest(shown))

    expect(executeCommand).toHaveBeenCalledWith(
      "tmc.updateExercises",
      "silent",
      true,
      shown.courseId,
    )
    expect(replyTo(panel, 1)).toMatchObject({ outcome: { ok: true } })
  })

  test("waits for a refresh of every course instead of racing it", async () => {
    const handlers = stubHandlers()
    const actionContext = courseDetailsContext()
    const { panel, listener, shown } = await mountCourseDetails(actionContext)
    const everyCourse = holdAction({
      key: ActionKeys.global("backgroundRefresh"),
      label: "Refreshing courses",
      feedback: { kind: "background" },
      whenRunning: "reject",
    })

    const refreshing = listener(refreshRequest(shown))
    await Promise.resolve()
    expect(handlers.updateCourse).not.toHaveBeenCalled()
    await everyCourse.finish()
    await refreshing

    expect(handlers.updateCourse).toHaveBeenCalledOnce()
    expect(replyTo(panel, 1)).toMatchObject({ outcome: { ok: true } })
  })

  test("notes a changed AI policy the refresh found in the course home", async () => {
    const handlers = stubHandlers()
    const course = moocLocalCourse({ aiPolicy: "no_ai" })
    handlers.updateCourse.mockResolvedValue(
      Ok({ isUpdated: true, warnings: [], aiPolicyChange: { course } }),
    )
    const actionContext = courseDetailsContext()
    const { listener, shown } = await mountCourseDetails(actionContext)

    await listener(refreshRequest(shown))

    expect(recentPolicyChanges.get(course)).toBeDefined()
  })

  test("answers with the course, not an error, when the student has logged out", async () => {
    const handlers = stubHandlers()
    handlers.updateCourse.mockResolvedValue(
      Err(Object.assign(new AuthorizationError("Not logged in."), { backend: "mooc" as const })),
    )
    const actionContext = createMockActionContext({
      loggedIn: false,
      startup: { userData: storedCourses(() => Ok(courseWith(2))) },
    })
    const { panel, listener, shown } = await mountCourseDetails(actionContext)

    await listener(refreshRequest(shown))

    expect(replyTo(panel, 1)).toMatchObject({ outcome: { ok: true } })
  })

  test("refuses a refresh from a panel no longer showing the course", async () => {
    const handlers = stubHandlers()
    const actionContext = courseDetailsContext()
    const { panel, listener } = await mountCourseDetails(actionContext)

    await listener(refreshRequest({ id: 9999 }))

    expect(handlers.updateCourse).not.toHaveBeenCalled()
    expect(replyTo(panel, 1)).toMatchObject({ outcome: { ok: false } })
  })

  test("does not pull the student back to a course they navigated away from", async () => {
    const handlers = stubHandlers()
    const update = Promise.withResolvers<unknown>()
    handlers.updateCourse.mockReturnValue(update.promise)
    const actionContext = courseDetailsContext()
    const { panel, listener, shown } = await mountCourseDetails(actionContext)

    const refreshing = listener(refreshRequest(shown))
    TmcPanel.renderSide(createMockContext(), actionContext, helpPanel())
    vi.mocked(panel.webview.postMessage).mockClear()
    update.resolve(Ok(true))
    await refreshing

    // The reply still goes out, to a panel id the webview no longer shows.
    expect(postedMessages(panel).map((m) => m.type)).toEqual(["reply"])
  })

  test("answers the panel even when the refresh throws", async () => {
    const handlers = stubHandlers()
    handlers.refreshLocalExercises.mockRejectedValue(new Error("rescan exploded"))
    const actionContext = courseDetailsContext()
    const { panel, listener, shown } = await mountCourseDetails(actionContext)

    await listener(refreshRequest(shown))

    expect(replyTo(panel, 1)).toMatchObject({
      outcome: { ok: false, error: { message: "Rescan exploded." } },
    })
  })
})

const vscodeMock = vscode as unknown as { env: { openExternal: (uri: vscode.Uri) => void } }

function stubOpenExternal(): ReturnType<typeof vi.fn> {
  const openExternal = vi.fn()
  Object.assign(vscodeMock.env, { openExternal })
  return openExternal
}

suite("TmcPanel host services for the webview", () => {
  test("copies text through VS Code's clipboard and tells the panel it did", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined)
    Object.assign(vscode.env, { clipboard: { writeText } })
    const shown = exerciseSubmissionPanel()
    const { panel, listener } = await mountSidePanel(
      createMockActionContext(),
      createMockContext(),
      shown,
    )

    await listener({
      type: "copyToClipboard",
      requestId: 1,
      sourcePanel: targetOf(shown),
      text: "Traceback (most recent call last)",
    })

    expect(writeText).toHaveBeenCalledWith("Traceback (most recent call last)")
    expect(replyTo(panel, 1)).toEqual({
      type: "reply",
      target: targetOf(shown),
      requestId: 1,
      outcome: { ok: true },
    })
  })

  test("says so when the clipboard refuses the text", async () => {
    const writeText = vi.fn().mockRejectedValue(new Error("no clipboard"))
    Object.assign(vscode.env, { clipboard: { writeText } })
    const shown = exerciseSubmissionPanel()
    const { panel, listener } = await mountSidePanel(
      createMockActionContext(),
      createMockContext(),
      shown,
    )

    await listener({
      type: "copyToClipboard",
      requestId: 1,
      sourcePanel: targetOf(shown),
      text: "x",
    })

    expect(replyTo(panel, 1)).toMatchObject({
      outcome: { ok: false, error: { message: "No clipboard." } },
    })
  })

  test("hands feedback answers for the panel the host shows to the feedback action", async () => {
    const handlers = stubHandlers()
    const actionContext = createMockActionContext()
    const shown = exerciseSubmissionPanel()
    const { panel, listener } = await mountSidePanel(actionContext, createMockContext(), shown)
    const answers = [{ questionId: 3, answer: "4" }]

    await listener({ type: "sendFeedback", requestId: 1, sourcePanel: targetOf(shown), answers })

    expect(handlers.sendSubmissionFeedback).toHaveBeenCalledWith(actionContext, shown.id, answers)
    expect(replyTo(panel, 1)).toEqual({
      type: "reply",
      target: targetOf(shown),
      requestId: 1,
      outcome: { ok: true },
    })
  })

  test("sends feedback once when the form sends it twice before the first send finishes", async () => {
    const handlers = stubHandlers()
    const sent = Promise.withResolvers<Ok<void>>()
    handlers.sendSubmissionFeedback.mockReturnValue(sent.promise)
    const shown = exerciseSubmissionPanel()
    const { panel, listener } = await mountSidePanel(
      createMockActionContext(),
      createMockContext(),
      shown,
    )
    const request = (requestId: number): Promise<void> =>
      listener({ type: "sendFeedback", requestId, sourcePanel: targetOf(shown), answers: [] })

    const first = request(1)
    await request(2)
    sent.resolve(Ok.EMPTY)
    await first

    expect(handlers.sendSubmissionFeedback).toHaveBeenCalledOnce()
    expect(replyTo(panel, 2)).toMatchObject({
      outcome: {
        ok: false,
        error: { message: "This submission's feedback is already being sent." },
      },
    })
  })

  test("reports a feedback failure to the form that sent it", async () => {
    const handlers = stubHandlers()
    handlers.sendSubmissionFeedback.mockResolvedValue(Err(new Error("server said no")))
    const shown = exerciseSubmissionPanel()
    const { panel, listener } = await mountSidePanel(
      createMockActionContext(),
      createMockContext(),
      shown,
    )

    await listener({
      type: "sendFeedback",
      requestId: 1,
      sourcePanel: targetOf(shown),
      answers: [],
    })

    expect(replyTo(panel, 1)).toEqual({
      type: "reply",
      target: targetOf(shown),
      requestId: 1,
      outcome: { ok: false, error: { message: "Server said no.", detailsId: expect.any(String) } },
    })
  })

  test("does not send feedback for a submission a stale panel names", async () => {
    const handlers = stubHandlers()
    const { panel, listener } = await mountSidePanel(
      createMockActionContext(),
      createMockContext(),
      exerciseSubmissionPanel(),
    )

    await listener({
      type: "sendFeedback",
      requestId: 1,
      sourcePanel: { id: 9999, type: "ExerciseSubmission" },
      answers: [],
    })

    expect(handlers.sendSubmissionFeedback).not.toHaveBeenCalled()
    expect(replyTo(panel, 1)).toMatchObject({ outcome: { ok: false } })
  })

  test("keeps waiting for the grading of the submission the host shows", async () => {
    const handlers = stubHandlers()
    const actionContext = createMockActionContext()
    const shown = exerciseSubmissionPanel()
    const { panel, listener } = await mountSidePanel(actionContext, createMockContext(), shown)

    await listener({ type: "keepWaitingForGrading", requestId: 1, sourcePanel: targetOf(shown) })

    expect(handlers.keepWaitingForGrading).toHaveBeenCalledWith(actionContext, shown.id)
    expect(replyTo(panel, 1)).toMatchObject({ outcome: { ok: true } })
  })

  test("does not wait for a submission a stale panel names", async () => {
    const handlers = stubHandlers()
    const { panel, listener } = await mountSidePanel(
      createMockActionContext(),
      createMockContext(),
      exerciseSubmissionPanel(),
    )

    await listener({
      type: "keepWaitingForGrading",
      requestId: 1,
      sourcePanel: { id: 9999, type: "ExerciseSubmission" },
    })

    expect(handlers.keepWaitingForGrading).not.toHaveBeenCalled()
    expect(replyTo(panel, 1)).toMatchObject({ outcome: { ok: false } })
  })

  test("logs a webview crash at error level", async () => {
    const error = vi.spyOn(Logger, "error").mockImplementation(() => {})
    onTestFinished(() => error.mockRestore())
    const { listener } = await mountSidePanel(createMockActionContext())

    await listener({ type: "webviewError", message: "boom", stack: "at App.svelte:1" })

    expect(error).toHaveBeenCalledWith(expect.stringContaining("boom"), "at App.svelte:1")
  })

  test.each([
    ["tmc.logs", []],
    ["tmc.myCourses", []],
    ["tmc.showAiUseProblem", []],
    ["tmc.showMoocLogin", []],
    ["workbench.action.restartExtensionHost", []],
    ["workbench.action.openSettings", ["testMyCode.logLevel"]],
    ["workbench.action.openIssueReporter", [{ extensionId: "moocfi.test-my-code" }]],
  ])("runs %s with the arguments the host chooses", async (command, args) => {
    const executeCommand = vi.spyOn(vscode.commands, "executeCommand").mockResolvedValue(undefined)
    onTestFinished(() => executeCommand.mockRestore())
    const { listener } = await mountSidePanel(createMockActionContext())

    await listener({ type: "runCommand", command })

    expect(executeCommand).toHaveBeenCalledExactlyOnceWith(command, ...args)
  })

  test("reveals the CLI folder of the help screen it is on, and no path the webview names", async () => {
    const executeCommand = vi.spyOn(vscode.commands, "executeCommand").mockResolvedValue(undefined)
    onTestFinished(() => executeCommand.mockRestore())
    const extensionContext = createMockContext()
    const shown = initializationErrorHelpPanel(createMockActionContext(), extensionContext)
    const { listener } = await mountSidePanel(createMockActionContext(), extensionContext, shown)

    await listener({
      type: "revealCliFolder",
      sourcePanel: targetOf(shown),
      path: "/etc",
    })

    expect(executeCommand).toHaveBeenCalledExactlyOnceWith(
      "revealFileInOS",
      expect.objectContaining({
        fsPath: path.join(extensionContext.globalStorageUri.fsPath, "cli"),
      }),
    )
  })

  test("runs no command outside the allow-list", async () => {
    const executeCommand = vi.spyOn(vscode.commands, "executeCommand").mockResolvedValue(undefined)
    onTestFinished(() => executeCommand.mockRestore())
    const { listener } = await mountSidePanel(createMockActionContext())

    await listener({ type: "runCommand", command: "tmc.wipe" })

    expect(executeCommand).not.toHaveBeenCalled()
  })
})

// Discards whatever panels a previous test left mounted.
function resetPanels(): void {
  TmcPanel.mainPanel?.dispose()
  TmcPanel.mainPanel = undefined
  TmcPanel.sidePanel?.dispose()
  TmcPanel.sidePanel = undefined
}

suite("TmcPanel main panel lifecycle", () => {
  beforeEach(resetPanels)
  afterEach(resetPanels)

  test("navigating the main panel reuses its webview instead of recreating it", async () => {
    const { panel, dispose, sendReady } = createFakeWebviewPanel()
    const createWebviewPanel = vi.mocked(vscode.window.createWebviewPanel)
    createWebviewPanel.mockClear()
    createWebviewPanel.mockReturnValue(panel)

    const extensionContext = createMockContext()
    const actionContext = createMockActionContext()

    TmcPanel.renderMain(extensionContext, actionContext, {
      id: nextPanelId(),
      type: "CourseDetails",
      courseId: idOfTmcCourse(42),
    })
    await sendReady()
    vi.mocked(panel.webview.postMessage).mockClear()
    TmcPanel.renderMain(extensionContext, actionContext, helpPanel())

    expect(createWebviewPanel).toHaveBeenCalledTimes(1)
    expect(dispose).not.toHaveBeenCalled()
    // `undefined` keeps the panel in whichever column the user moved it to.
    expect(panel.reveal).toHaveBeenCalledWith(undefined, false)
    expect(panel.webview.postMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "setPanel",
        panel: expect.objectContaining({ type: "ErrorHelp" }),
      }),
    )
  })

  test("records the course its main panel shows on screen, for notifications to defer to", async () => {
    const fake = createFakeWebviewPanel()
    vi.mocked(vscode.window.createWebviewPanel).mockReturnValue(fake.panel)
    const extensionContext = createMockContext()
    const actionContext = createMockActionContext()

    TmcPanel.renderMain(extensionContext, actionContext, {
      id: nextPanelId(),
      type: "CourseDetails",
      courseId: idOfTmcCourse(42),
    })
    await fake.sendReady()
    expect(shownCourseHome.isShowing(idOfTmcCourse(42))).toBe(true)

    fake.hide()
    expect(shownCourseHome.isShowing(idOfTmcCourse(42))).toBe(false)

    await fake.reveal()
    TmcPanel.renderMain(extensionContext, actionContext, helpPanel())
    expect(shownCourseHome.isShowing(idOfTmcCourse(42))).toBe(false)
  })

  test("reloading a shown add-course screen redraws it as a new one, which lists again", async () => {
    const fake = createFakeWebviewPanel()
    vi.mocked(vscode.window.createWebviewPanel).mockReturnValue(fake.panel)
    const route = { id: nextPanelId(), type: "AddCourse" } as const
    TmcPanel.renderMain(createMockContext(), createMockActionContext(), route)
    await fake.sendReady()
    vi.mocked(fake.panel.webview.postMessage).mockClear()

    TmcPanel.reloadAddCourse()

    expect(fake.panel.webview.postMessage).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        type: "setPanel",
        panel: { id: route.id + 1, type: "AddCourse" },
      }),
    )
  })

  test("navigating the main panel leaves the side panel standing", async () => {
    const extensionContext = createMockContext()
    const actionContext = createMockActionContext()
    const createWebviewPanel = vi.mocked(vscode.window.createWebviewPanel)

    createWebviewPanel.mockReturnValue(createFakeWebviewPanel().panel)
    TmcPanel.renderMain(extensionContext, actionContext, {
      id: nextPanelId(),
      type: "CourseDetails",
      courseId: idOfTmcCourse(42),
    })
    const side = createFakeWebviewPanel()
    createWebviewPanel.mockReturnValue(side.panel)
    TmcPanel.renderSide(extensionContext, actionContext, {
      id: nextPanelId(),
      type: "CourseDetails",
      courseId: idOfTmcCourse(42),
    })

    TmcPanel.renderMain(extensionContext, actionContext, helpPanel())

    expect(side.dispose).not.toHaveBeenCalled()
    expect(TmcPanel.sidePanel).toBeDefined()
  })

  test("closing the main panel leaves the side panel standing", async () => {
    const createWebviewPanel = vi.mocked(vscode.window.createWebviewPanel)
    createWebviewPanel.mockReturnValue(createFakeWebviewPanel().panel)
    renderMainPanel({
      id: nextPanelId(),
      type: "CourseDetails",
      courseId: idOfTmcCourse(42),
    })
    const side = createFakeWebviewPanel()
    createWebviewPanel.mockReturnValue(side.panel)
    renderSidePanel({
      id: nextPanelId(),
      type: "CourseDetails",
      courseId: idOfTmcCourse(42),
    })

    TmcPanel.mainPanel?.dispose()

    expect(side.dispose).not.toHaveBeenCalled()
    expect(TmcPanel.sidePanel).toBeDefined()
  })

  test("re-entering dispose tears the panel down only once", async () => {
    const { panel, dispose } = createFakeWebviewPanel()
    vi.mocked(vscode.window.createWebviewPanel).mockReturnValue(panel)

    TmcPanel.renderMain(createMockContext(), createMockActionContext(), {
      id: nextPanelId(),
      type: "CourseDetails",
      courseId: idOfTmcCourse(42),
    })
    const mainPanel = TmcPanel.mainPanel
    expect(mainPanel).toBeDefined()

    mainPanel?.dispose()

    expect(dispose).toHaveBeenCalledTimes(1)
    expect(TmcPanel.mainPanel).toBeUndefined()
  })
})

/** Shows each login's screen in a fresh main panel; returns the panel and what it was sent. */
function showLogins(): ReturnType<typeof createFakeWebviewPanel> & { posted: () => unknown[] } {
  const fake = createFakeWebviewPanel()
  vi.mocked(vscode.window.createWebviewPanel).mockReturnValue(fake.panel)
  const subscription = TmcPanel.showLoginScreens(createMockContext(), createMockActionContext())
  onTestFinished(() => subscription.dispose())
  return {
    ...fake,
    posted: () => vi.mocked(fake.panel.webview.postMessage).mock.calls.map(([m]) => m),
  }
}

suite("TmcPanel login screens", () => {
  beforeEach(resetPanels)
  afterEach(resetPanels)

  test("a login opens its screen in the main panel and sends it each view", async () => {
    const fake = showLogins()

    const panel = loginScreens.open({}, { phase: "requestingCode" })
    await fake.sendReady()
    loginScreens.update(panel, {
      phase: "waiting",
      userCode: "WXYZ-0001",
      verificationUrl: "https://courses.mooc.fi/oauth_device",
      expiresAt: "2026-11-16T10:15:00.000Z",
    })

    expect(fake.posted()).toEqual([
      { type: "setPanel", panel },
      { type: "loginView", target: targetOf(panel), view: { phase: "requestingCode" } },
      {
        type: "loginView",
        target: targetOf(panel),
        view: expect.objectContaining({ phase: "waiting", userCode: "WXYZ-0001" }),
      },
    ])
  })

  test("a login done with its screen closes it, but not a screen shown since", async () => {
    const fake = showLogins()
    const panel = loginScreens.open({}, { phase: "requestingCode" })

    TmcPanel.renderMain(createMockContext(), createMockActionContext(), helpPanel())
    loginScreens.close(panel)
    expect(fake.dispose).not.toHaveBeenCalled()

    const next = loginScreens.open({}, { phase: "requestingCode" })
    loginScreens.close(next)
    expect(fake.dispose).toHaveBeenCalledOnce()
  })

  test("closing the screen or showing another one there tells its login", async () => {
    showLogins()
    const left: number[] = []
    const subscription = loginScreens.onDidLeave(({ panelId }) => left.push(panelId))
    onTestFinished(() => subscription.dispose())

    const first = loginScreens.open({}, { phase: "requestingCode" })
    TmcPanel.renderMain(createMockContext(), createMockActionContext(), first)
    expect(left).toEqual([])
    TmcPanel.renderMain(createMockContext(), createMockActionContext(), helpPanel())
    expect(left).toEqual([first.id])

    const second = loginScreens.open({}, { phase: "requestingCode" })
    TmcPanel.mainPanel?.dispose()
    expect(left).toEqual([first.id, second.id])
  })

  test("the screen's buttons reach the login it shows, and Try Again starts a new one", async () => {
    const executeCommand = vi.spyOn(vscode.commands, "executeCommand").mockResolvedValue(undefined)
    const fake = showLogins()
    const panel = loginScreens.open({ isAddingCourse: true }, { phase: "requestingCode" })
    await fake.sendReady()
    const requested: unknown[] = []
    const subscription = loginScreens.onDidRequestAction((action) => requested.push(action))
    onTestFinished(() => subscription.dispose())
    const listener = fake.getMessageListener()

    await listener({ type: "loginAction", sourcePanel: targetOf(panel), action: "cancel" })
    await listener({ type: "loginAction", sourcePanel: targetOf(panel), action: "tryAgain" })
    await listener({
      type: "loginAction",
      sourcePanel: { id: panel.id + 1000, type: "Login" },
      action: "openVerificationPage",
    })

    expect(requested).toEqual([{ panelId: panel.id, action: "cancel" }])
    expect(executeCommand).toHaveBeenCalledExactlyOnceWith("tmc.showMoocLogin", {
      isAddingCourse: true,
    })
  })

  test("copies the login code for the screen", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined)
    Object.assign(vscode.env, { clipboard: { writeText } })
    const fake = showLogins()
    const panel = loginScreens.open({}, { phase: "requestingCode" })
    await fake.sendReady()

    await fake.getMessageListener()({
      type: "copyToClipboard",
      requestId: 3,
      sourcePanel: targetOf(panel),
      text: "WXYZ-0001",
    })

    expect(writeText).toHaveBeenCalledWith("WXYZ-0001")
    expect(replyTo(fake.panel, 3)).toMatchObject({ outcome: { ok: true } })
  })
})

function renderMainPanel(panel: Panel): void {
  TmcPanel.renderMain(createMockContext(), createMockActionContext(), panel)
}

function renderSidePanel(panel: Panel): void {
  TmcPanel.renderSide(createMockContext(), createMockActionContext(), panel)
}

function shownPhases(panel: vscode.WebviewPanel): string[] {
  return (postedMessages(panel) as PanelMessage[]).flatMap((message) =>
    message.type === "submissionView" ? [message.view.phase] : [],
  )
}

/** A side panel showing a failed submission, with an auth state the test drives. */
async function mountFailedSubmission(error: SubmissionView["error"]): Promise<{
  panel: vscode.WebviewPanel
  shown: ExerciseSubmissionPanel
  setAuth: (loggedIn: boolean) => void
  exercise: { current: ReturnType<typeof moocCourseExercise> }
}> {
  const { panel, sendReady } = createFakeWebviewPanel()
  vi.mocked(vscode.window.createWebviewPanel).mockReturnValue(panel)
  const exercise = { current: moocCourseExercise({ name: "loops" }) }
  const changed = new vscode.EventEmitter<undefined>()
  const actionContext = createMockActionContext({
    startup: {
      workspaceManager: {
        getExercise: () => ({}),
        onDidChangeExercises: changed.event,
      } as unknown as WorkspaceManager,
      userData: {
        getExercise: () => Ok({ exercise: makeMoocKind(exercise.current) }),
        onDidChangeCourses: changed.event,
      } as unknown as UserData,
    },
  })
  const listeners: ((loggedIn: boolean) => void)[] = []
  let isLoggedIn = true
  actionContext.authState = {
    ...actionContext.authState,
    get loggedIn() {
      return isLoggedIn
    },
    subscribe: (listener) => void listeners.push(listener),
  }
  const subscription = TmcPanel.showSubmissionViews(createMockContext(), actionContext)
  onTestFinished(() => subscription.dispose())
  const shown = exerciseSubmissionPanel()
  submissionViews.open(shown)
  await sendReady()
  submissionViews.update({
    panel: shown,
    view: submitFailedView(error ?? { message: "Failed." }),
    shouldReopen: false,
  })
  return {
    panel,
    shown,
    exercise,
    setAuth: (loggedIn) => {
      isLoggedIn = loggedIn
      for (const listener of listeners) {
        listener(loggedIn)
      }
    },
  }
}

suite("TmcPanel side panel placement", () => {
  beforeEach(resetPanels)
  afterEach(resetPanels)

  test("opens submission results beside the first group without taking its focus", () => {
    const createWebviewPanel = vi.mocked(vscode.window.createWebviewPanel)
    createWebviewPanel.mockClear()
    createWebviewPanel.mockReturnValue(createFakeWebviewPanel().panel)

    renderSidePanel(exerciseSubmissionPanel())

    expect(createWebviewPanel).toHaveBeenCalledWith(
      "tmc.sidePanel",
      expect.any(String),
      { viewColumn: vscode.ViewColumn.Two, preserveFocus: true },
      expect.anything(),
    )
  })

  test("re-shows submission results where the user left them, still without focus", () => {
    const { panel } = createFakeWebviewPanel()
    vi.mocked(vscode.window.createWebviewPanel).mockReturnValue(panel)
    renderSidePanel(exerciseSubmissionPanel())

    renderSidePanel(exerciseSubmissionPanel())

    expect(panel.reveal).toHaveBeenCalledExactlyOnceWith(undefined, true)
  })

  test("moves submission results Error Details put in the first group back beside it", () => {
    const { panel } = createFakeWebviewPanel()
    vi.mocked(vscode.window.createWebviewPanel).mockReturnValue(panel)
    renderSidePanel(exerciseSubmissionPanel())
    Object.assign(panel, { viewColumn: vscode.ViewColumn.One })

    renderSidePanel(exerciseSubmissionPanel())

    expect(panel.reveal).toHaveBeenCalledExactlyOnceWith(vscode.ViewColumn.Two, true)
  })

  test("opens Error Details asked from a screen in that screen's group, focused", () => {
    const side = createFakeWebviewPanel()
    const main = createFakeWebviewPanel()
    const createWebviewPanel = vi.mocked(vscode.window.createWebviewPanel)
    createWebviewPanel.mockClear()
    createWebviewPanel.mockReturnValueOnce(side.panel).mockReturnValueOnce(main.panel)
    renderSidePanel(exerciseSubmissionPanel())
    Object.assign(side.panel, { viewColumn: vscode.ViewColumn.Two })

    TmcPanel.renderBeside(createMockContext(), createMockActionContext(), helpPanel(), "side")

    expect(createWebviewPanel).toHaveBeenLastCalledWith(
      MAIN_PANEL_VIEW_TYPE,
      expect.any(String),
      { viewColumn: vscode.ViewColumn.Two, preserveFocus: false },
      expect.anything(),
    )

    Object.assign(main.panel, { viewColumn: vscode.ViewColumn.One })
    TmcPanel.renderBeside(createMockContext(), createMockActionContext(), helpPanel(), "main")

    expect(side.panel.reveal).toHaveBeenLastCalledWith(vscode.ViewColumn.One, false)
  })

  test("sends submission views to the side panel and not the main one", async () => {
    const main = createFakeWebviewPanel()
    const side = createFakeWebviewPanel()
    vi.mocked(vscode.window.createWebviewPanel)
      .mockReturnValueOnce(main.panel)
      .mockReturnValueOnce(side.panel)
    renderMainPanel(helpPanel())
    const shown = exerciseSubmissionPanel()
    renderSidePanel(shown)
    await main.sendReady()
    await side.sendReady()
    vi.mocked(main.panel.webview.postMessage).mockClear()

    showSubmissionView(shown, "Graded")

    expect(side.panel.webview.postMessage).toHaveBeenLastCalledWith(
      expect.objectContaining({ type: "submissionView" }),
    )
    expect(main.panel.webview.postMessage).not.toHaveBeenCalled()
  })

  test("opens a new submission in the side panel", () => {
    const { panel } = createFakeWebviewPanel()
    vi.mocked(vscode.window.createWebviewPanel).mockReturnValue(panel)
    const subscription = TmcPanel.showSubmissionViews(createMockContext(), submissionContext())
    onTestFinished(() => subscription.dispose())
    const shown = exerciseSubmissionPanel()

    submissionViews.open(shown)

    expect(TmcPanel.sidePanel).toBeDefined()
    expect(panel.title).toBe(`Results: ${shown.exerciseName}`)
  })

  test("reopens a closed side panel for a submission's outcome, not for its progress", async () => {
    const { panel, sendReady } = createFakeWebviewPanel()
    const createWebviewPanel = vi.mocked(vscode.window.createWebviewPanel)
    createWebviewPanel.mockClear()
    createWebviewPanel.mockReturnValue(panel)
    const subscription = TmcPanel.showSubmissionViews(createMockContext(), submissionContext())
    onTestFinished(() => subscription.dispose())
    const shown = exerciseSubmissionPanel()
    const graded = submissionViewFor(shown, "Graded")

    submissionViews.update({ panel: shown, view: graded.view, shouldReopen: false })
    expect(createWebviewPanel).not.toHaveBeenCalled()

    submissionViews.update({ panel: shown, view: graded.view, shouldReopen: true })
    await sendReady()

    expect(createWebviewPanel).toHaveBeenCalledOnce()
    expect(postedMessages(panel)).toEqual([
      expect.objectContaining({ type: "setPanel", panel: shown }),
      graded,
    ])
  })

  test("offers a background submission's outcome instead of leaving the shown one", async () => {
    const { panel, sendReady } = createFakeWebviewPanel()
    vi.mocked(vscode.window.createWebviewPanel).mockReturnValue(panel)
    const actionContext = submissionContext()
    const subscription = TmcPanel.showSubmissionViews(createMockContext(), actionContext)
    onTestFinished(() => subscription.dispose())
    const shown = exerciseSubmissionPanel()
    const background = { ...exerciseSubmissionPanel(), exerciseName: "part01-02_other" }
    submissionViews.open(shown)
    await sendReady()
    const offered = Promise.withResolvers<boolean>()
    vi.mocked(actionContext.dialog.offer).mockReturnValueOnce(offered.promise)
    vi.mocked(panel.webview.postMessage).mockClear()
    const graded = submissionViewFor(background, "Graded")

    submissionViews.update({ panel: background, view: graded.view, shouldReopen: true })

    expect(actionContext.dialog.offer).toHaveBeenCalledWith(
      "Submission of part01-02_other: Graded",
      "Show Result",
    )
    expect(panel.webview.postMessage).not.toHaveBeenCalled()

    offered.resolve(true)
    await vi.waitFor(() =>
      expect(postedMessages(panel)).toEqual([
        expect.objectContaining({ type: "setPanel", panel: background }),
        graded,
      ]),
    )
  })

  test("tells the shown submission when its exercise leaves the disk", async () => {
    const { panel, sendReady } = createFakeWebviewPanel()
    vi.mocked(vscode.window.createWebviewPanel).mockReturnValue(panel)
    const exercise = { isOnDisk: true, isInCourse: true }
    const changed = new vscode.EventEmitter<undefined>()
    const subscription = TmcPanel.showSubmissionViews(
      createMockContext(),
      submissionContext(exercise, changed),
    )
    onTestFinished(() => subscription.dispose())
    const shown = exerciseSubmissionPanel()
    submissionViews.open(shown)
    await sendReady()
    submissionViews.update({
      panel: shown,
      view: submissionViewFor(shown, "Graded").view,
      shouldReopen: false,
    })

    exercise.isOnDisk = false
    changed.fire(undefined)

    const views = (postedMessages(panel) as PanelMessage[]).flatMap((message) =>
      message.type === "submissionView" ? [message.view.exerciseState] : [],
    )
    expect(views).toEqual([undefined, "notOnDisk"])
  })

  test("shows a failure of a command on the shown exercise in its results screen", async () => {
    const { panel, sendReady } = createFakeWebviewPanel()
    vi.mocked(vscode.window.createWebviewPanel).mockReturnValue(panel)
    const subscription = TmcPanel.showSubmissionViews(createMockContext(), submissionContext())
    onTestFinished(() => subscription.dispose())
    const shown = exerciseSubmissionPanel()
    submissionViews.open(shown)
    await sendReady()
    vi.mocked(panel.webview.postMessage).mockClear()

    submissionViews
      .failureSink(shown.exerciseId)
      .show("Exercise submission failed.", new Error("No tries left."), "warning")
    submissionViews
      .failureSink({ ...shown.exerciseId, data: { tmcExerciseId: 999 } } as typeof shown.exerciseId)
      .show("Exercise submission failed.", new Error("Another exercise."), "warning")

    expect(postedMessages(panel)).toEqual([
      {
        type: "operationFailed",
        target: targetOf(shown),
        failure: {
          serial: expect.any(Number),
          tone: "warning",
          operation: "Exercise submission failed.",
          error: { message: "No tries left.", detailsId: expect.any(String) },
        },
      },
    ])
  })

  test("turns the shown submission's Submit into Log In to Submit while logged out", async () => {
    const { panel, sendReady } = createFakeWebviewPanel()
    vi.mocked(vscode.window.createWebviewPanel).mockReturnValue(panel)
    const actionContext = submissionContext()
    const listeners: ((loggedIn: boolean) => void)[] = []
    let isLoggedIn = true
    actionContext.authState = {
      ...actionContext.authState,
      get loggedIn() {
        return isLoggedIn
      },
      subscribe: (listener) => void listeners.push(listener),
    }
    const subscription = TmcPanel.showSubmissionViews(createMockContext(), actionContext)
    onTestFinished(() => subscription.dispose())
    const shown = exerciseSubmissionPanel()
    submissionViews.open(shown)
    await sendReady()
    submissionViews.update({
      panel: shown,
      view: submissionViewFor(shown, "Graded").view,
      shouldReopen: false,
    })

    isLoggedIn = false
    for (const listener of listeners) {
      listener(false)
    }

    const views = (postedMessages(panel) as PanelMessage[]).flatMap((message) =>
      message.type === "submissionView" ? [message.view.isLoggedOut] : [],
    )
    expect(views).toEqual([undefined, true])
  })

  const LOGGED_OUT_ERROR = {
    message: "You were logged out. Log in again.",
    actions: [{ label: "Log In", command: "tmc.showMoocLogin" as const }],
  }

  test("a login replaces a failed submission with the exercise's standing", async () => {
    const { panel, setAuth } = await mountFailedSubmission(LOGGED_OUT_ERROR)
    setAuth(false)
    expect(shownPhases(panel).at(-1)).toBe("failed")

    setAuth(true)

    expect(shownPhases(panel).at(-1)).toBe("standing")
  })

  test("a logout replaces a failure that logging in would not fix", async () => {
    const { panel, setAuth } = await mountFailedSubmission({ message: "Try again later." })

    setAuth(false)

    expect(shownPhases(panel).at(-1)).toBe("standing")
  })

  test("a failed submission gives way once the exercise can no longer be submitted", async () => {
    const { panel, exercise, setAuth } = await mountFailedSubmission({ message: "Try again." })
    exercise.current = { ...exercise.current, deadline: "2000-01-01T00:00:00Z" }

    setAuth(true)

    const last = (postedMessages(panel) as PanelMessage[]).findLast(
      (message) => message.type === "submissionView",
    )
    expect(last).toMatchObject({
      view: {
        phase: "standing",
        headline: "Deadline passed",
        submitRefusal: "The deadline of loops has passed, so it can no longer be submitted.",
      },
    })
  })

  test("a login takes back the failures each screen shows", async () => {
    const { panel, shown, setAuth } = await mountFailedSubmission(undefined)
    submissionViews
      .failureSink(shown.exerciseId)
      .show("Could not run the tests.", new Error("No tries left."), "error")
    setAuth(false)
    vi.mocked(panel.webview.postMessage).mockClear()

    setAuth(true)

    expect(postedMessages(panel)).toContainEqual({
      type: "failuresCleared",
      target: targetOf(shown),
    })
  })

  test("an operation that succeeds takes back its failure in the results screen", async () => {
    const { panel, shown } = await mountFailedSubmission(undefined)
    const sink = submissionViews.failureSink(shown.exerciseId)
    sink.show("Could not run the tests.", new Error("boom"), "error")
    vi.mocked(panel.webview.postMessage).mockClear()

    sink.clear("Could not run the tests.")

    expect(postedMessages(panel)).toEqual([
      { type: "failuresCleared", target: targetOf(shown), operation: "Could not run the tests." },
    ])
  })

  test("tells the shown submission the tries left, and why the backend would refuse another", async () => {
    const { panel, sendReady } = createFakeWebviewPanel()
    vi.mocked(vscode.window.createWebviewPanel).mockReturnValue(panel)
    let exercise = moocCourseExercise({ name: "loops", maxTries: 2, triesLeft: 1 })
    const changed = new vscode.EventEmitter<undefined>()
    const context = createMockActionContext({
      startup: {
        workspaceManager: {
          getExercise: () => ({}),
          onDidChangeExercises: changed.event,
        } as unknown as WorkspaceManager,
        userData: {
          getExercise: () => Ok({ exercise: makeMoocKind(exercise) }),
          onDidChangeCourses: changed.event,
        } as unknown as UserData,
      },
    })
    const subscription = TmcPanel.showSubmissionViews(createMockContext(), context)
    onTestFinished(() => subscription.dispose())
    const shown = exerciseSubmissionPanel()
    submissionViews.open(shown)
    await sendReady()
    submissionViews.update({
      panel: shown,
      view: submissionViewFor(shown, "Some tests failed").view,
      shouldReopen: false,
    })

    exercise = { ...exercise, triesLeft: 0 }
    changed.fire(undefined)

    const views = (postedMessages(panel) as PanelMessage[]).flatMap((message) =>
      message.type === "submissionView"
        ? [[message.view.triesLeft, message.view.submitRefusal]]
        : [],
    )
    expect(views).toEqual([
      [1, undefined],
      [0, "You have no tries left on loops, so it can no longer be submitted."],
    ])
  })

  test("an exercise whose chapter closes reads as not open yet, not as removed", async () => {
    const { panel, sendReady } = createFakeWebviewPanel()
    vi.mocked(vscode.window.createWebviewPanel).mockReturnValue(panel)
    const exercise = moocCourseExercise({
      name: "loops",
      chapter: { name: "Loops", number: 2 },
      triesLeft: 1,
    })
    let isClosed = false
    const course = () =>
      makeMoocKind(
        moocLocalCourse({
          exercises: isClosed ? [] : [exercise],
          ...(isClosed
            ? {
                closedChapters: [
                  {
                    name: "Loops",
                    number: 2,
                    opensAt: "2100-01-01T00:00:00Z",
                    exercises: [exercise],
                  },
                ],
              }
            : {}),
        }).data,
      )
    const changed = new vscode.EventEmitter<undefined>()
    const context = createMockActionContext({
      startup: {
        workspaceManager: {
          getExercise: () => ({}),
          onDidChangeExercises: changed.event,
        } as unknown as WorkspaceManager,
        userData: {
          getExercise: () =>
            isClosed
              ? Err(new Error("not listed"))
              : Ok({ course: course(), exercise: makeMoocKind(exercise) }),
          getExerciseInClosedChapter: () =>
            Ok({ course: course(), exercise: makeMoocKind(exercise) }),
          getCourse: () => Ok(course()),
          onDidChangeCourses: changed.event,
        } as unknown as UserData,
      },
    })
    const subscription = TmcPanel.showSubmissionViews(createMockContext(), context)
    onTestFinished(() => subscription.dispose())
    const shown = exerciseSubmissionPanel()
    submissionViews.open(shown)
    await sendReady()
    submissionViews.update({
      panel: shown,
      view: submissionViewFor(shown, "Some tests failed").view,
      shouldReopen: false,
    })

    isClosed = true
    changed.fire(undefined)

    const views = (postedMessages(panel) as PanelMessage[]).flatMap((message) =>
      message.type === "submissionView"
        ? [[message.view.exerciseState, message.view.submitRefusal]]
        : [],
    )
    expect(views.at(-1)).toEqual([
      undefined,
      'loops can be submitted once the chapter "Loops" opens.',
    ])
  })

  test("offers no Next once the course no longer takes the student's submissions", async () => {
    const { panel, sendReady } = createFakeWebviewPanel()
    vi.mocked(vscode.window.createWebviewPanel).mockReturnValue(panel)
    const passed = moocCourseExercise({ name: "loops", passed: true, awardedPoints: 1 })
    const next = moocCourseExercise({ id: "dddddddd-dddd-4ddd-addd-dddddddddddd", name: "lists" })
    let isNotEnrolled = false
    const course = () =>
      makeMoocKind(moocLocalCourse({ exercises: [passed, next], notEnrolled: isNotEnrolled }).data)
    const changed = new vscode.EventEmitter<undefined>()
    const context = createMockActionContext({
      startup: {
        workspaceManager: {
          getExercise: () => ({}),
          onDidChangeExercises: changed.event,
        } as unknown as WorkspaceManager,
        userData: {
          getExercise: (id: ExerciseIdentifier) =>
            Ok({
              course: course(),
              exercise: makeMoocKind(
                id.kind === "mooc" && id.data.moocExerciseId === next.id ? next : passed,
              ),
            }),
          getCourse: () => Ok(course()),
          onDidChangeCourses: changed.event,
        } as unknown as UserData,
      },
    })
    const subscription = TmcPanel.showSubmissionViews(createMockContext(), context)
    onTestFinished(() => subscription.dispose())
    const shown = exerciseSubmissionPanel()
    submissionViews.open(shown)
    await sendReady()
    submissionViews.update({
      panel: shown,
      view: {
        ...submissionViewFor(shown, "Passed").view,
        phase: "finished",
        isExercisePassed: true,
        nextExercise: { id: makeTmcKind({ tmcExerciseId: 2 }), name: "lists" },
      },
      shouldReopen: false,
    })

    isNotEnrolled = true
    changed.fire(undefined)

    const nextNames = (postedMessages(panel) as PanelMessage[]).flatMap((message) =>
      message.type === "submissionView" ? [message.view.nextExercise?.name] : [],
    )
    expect(nextNames).toEqual(["lists", undefined])
  })

  test("a pass a review holds back since is no pass, and still leads on", async () => {
    const { panel, sendReady } = createFakeWebviewPanel()
    vi.mocked(vscode.window.createWebviewPanel).mockReturnValue(panel)
    const passed = () =>
      isHeld
        ? moocCourseExercise({ name: "loops", pendingReview: "awaits_chapter_lock" })
        : moocCourseExercise({ name: "loops", passed: true, awardedPoints: 1 })
    const next = moocCourseExercise({ id: "dddddddd-dddd-4ddd-addd-dddddddddddd", name: "lists" })
    let isHeld = false
    const course = () => makeMoocKind(moocLocalCourse({ exercises: [passed(), next] }).data)
    const changed = new vscode.EventEmitter<undefined>()
    const context = createMockActionContext({
      startup: {
        workspaceManager: {
          getExercise: () => ({}),
          onDidChangeExercises: changed.event,
        } as unknown as WorkspaceManager,
        userData: {
          getExercise: (id: ExerciseIdentifier) =>
            Ok({
              course: course(),
              exercise: makeMoocKind(
                id.kind === "mooc" && id.data.moocExerciseId === next.id ? next : passed(),
              ),
            }),
          getCourse: () => Ok(course()),
          onDidChangeCourses: changed.event,
        } as unknown as UserData,
      },
    })
    const subscription = TmcPanel.showSubmissionViews(createMockContext(), context)
    onTestFinished(() => subscription.dispose())
    const shown = {
      ...exerciseSubmissionPanel(),
      exerciseId: makeMoocKind({ moocExerciseId: passed().id }),
      backend: "mooc" as const,
    }
    submissionViews.open(shown)
    await sendReady()
    submissionViews.update({
      panel: shown,
      view: {
        ...submissionViewFor(shown, "Passed").view,
        phase: "finished",
        isExercisePassed: true,
        nextExercise: { id: makeTmcKind({ tmcExerciseId: 2 }), name: "lists" },
      },
      shouldReopen: false,
    })

    isHeld = true
    changed.fire(undefined)

    const standings = (postedMessages(panel) as PanelMessage[]).flatMap((message) =>
      message.type === "submissionView"
        ? [[message.view.isExercisePassed, message.view.nextExercise?.name]]
        : [],
    )
    expect(standings).toEqual([
      [true, "lists"],
      [false, "lists"],
    ])
  })

  test("a mooc exercise a course refresh marks passed gets no model solution link", async () => {
    const { panel, sendReady } = createFakeWebviewPanel()
    vi.mocked(vscode.window.createWebviewPanel).mockReturnValue(panel)
    const pageUrl = "http://project-331.local/org/uh-cs/courses/c/chapter-1/loops"
    let exercise = moocCourseExercise({ name: "loops", pageUrl })
    const changed = new vscode.EventEmitter<undefined>()
    const context = createMockActionContext({
      startup: {
        workspaceManager: {
          getExercise: () => ({}),
          onDidChangeExercises: changed.event,
        } as unknown as WorkspaceManager,
        userData: {
          getExercise: () => Ok({ exercise: makeMoocKind(exercise) }),
          onDidChangeCourses: changed.event,
        } as unknown as UserData,
      },
    })
    const subscription = TmcPanel.showSubmissionViews(createMockContext(), context)
    onTestFinished(() => subscription.dispose())
    const shown = exerciseSubmissionPanel()
    submissionViews.open(shown)
    await sendReady()
    submissionViews.update({
      panel: shown,
      view: { ...submissionViewFor(shown, "Passed").view, phase: "finished" },
      shouldReopen: false,
    })

    exercise = { ...exercise, passed: true }
    changed.fire(undefined)

    const solutionUrls = (postedMessages(panel) as PanelMessage[]).flatMap((message) =>
      message.type === "submissionView" ? [message.view.solutionUrl] : [],
    )
    expect(solutionUrls).toEqual([undefined, undefined])
  })

  test("closes the shown submission once the submissions are cleared, as at logout", async () => {
    const { panel, sendReady } = createFakeWebviewPanel()
    vi.mocked(vscode.window.createWebviewPanel).mockReturnValue(panel)
    const subscription = TmcPanel.showSubmissionViews(createMockContext(), submissionContext())
    onTestFinished(() => subscription.dispose())
    submissionViews.open(exerciseSubmissionPanel())
    await sendReady()

    submissionViews.clear()

    expect(panel.dispose).toHaveBeenCalled()
  })

  test("a later submission of the same exercise forgets the earlier one's view", () => {
    const earlier = exerciseSubmissionPanel()
    submissionViews.update({
      panel: earlier,
      view: submissionViewFor(earlier, "Graded").view,
      shouldReopen: false,
    })

    submissionViews.open(exerciseSubmissionPanel())

    expect(submissionViews.latestView(earlier.id)).toBeUndefined()
  })
})

suite("TmcPanel tab identity", () => {
  beforeEach(resetPanels)
  afterEach(resetPanels)

  function mainPanelTitleFor(
    panel: Panel,
    actionContext: ActionContext = createMockActionContext(),
  ): string {
    resetPanels()
    const { panel: webviewPanel } = createFakeWebviewPanel()
    vi.mocked(vscode.window.createWebviewPanel).mockReturnValue(webviewPanel)
    TmcPanel.renderMain(createMockContext(), actionContext, panel)
    return webviewPanel.title
  }

  test("names each screen instead of calling every tab TestMyCode", () => {
    expect(mainPanelTitleFor(helpPanel())).toBe("TestMyCode Help")
  })

  test("titles a course's tab with the course title, not its slug", () => {
    const actionContext = createMockActionContext({
      startup: { userData: storedCourses(() => Ok(courseWith(0))) },
    })
    const title = mainPanelTitleFor(
      {
        id: nextPanelId(),
        type: "CourseDetails",
        courseId: idOfTmcCourse(42),
      },
      actionContext,
    )

    expect(title).toBe("Python Course")
  })

  test("names the exercise a results tab belongs to", () => {
    const title = mainPanelTitleFor(exerciseSubmissionPanel())

    expect(title).toBe("Results: part01-01_hello")
  })

  test("retitles a reused tab when it navigates", () => {
    const { panel } = createFakeWebviewPanel()
    vi.mocked(vscode.window.createWebviewPanel).mockReturnValue(panel)
    renderMainPanel(helpPanel())

    renderMainPanel({
      id: nextPanelId(),
      type: "CourseDetails",
      courseId: idOfTmcCourse(42),
    })

    expect(panel.title).toBe("Course Home")
  })

  test("carries the extension's icon for both theme kinds, and a find widget", () => {
    const { panel } = createFakeWebviewPanel()
    const createWebviewPanel = vi.mocked(vscode.window.createWebviewPanel)
    createWebviewPanel.mockClear()
    createWebviewPanel.mockReturnValue(panel)

    renderMainPanel(helpPanel())

    expect(panel.iconPath).toEqual({
      light: vscode.Uri.joinPath(vscode.Uri.file("/ext"), "media", "TMC-light.svg"),
      dark: vscode.Uri.joinPath(vscode.Uri.file("/ext"), "media", "TMC.svg"),
    })
    expect(createWebviewPanel.mock.calls[0]?.[3]).toMatchObject({ enableFindWidget: true })
  })
})

// Returns the document `TmcPanel`'s constructor hands the webview host.
async function mountedWebviewHtml(): Promise<string> {
  resetPanels()
  const { panel } = createFakeWebviewPanel()
  vi.mocked(vscode.window.createWebviewPanel).mockReturnValue(panel)

  TmcPanel.renderMain(createMockContext(), createMockActionContext(), {
    id: nextPanelId(),
    type: "CourseDetails",
    courseId: idOfTmcCourse(42),
  })
  return panel.webview.html
}

function nonceOf(html: string): string {
  const nonce = /<meta property="csp-nonce" content="([^"]*)"/.exec(html)?.[1]
  if (nonce === undefined) {
    throw new Error("the document declares no csp-nonce")
  }
  return nonce
}

function contentSecurityPolicyOf(html: string): string {
  const policy = /http-equiv="Content-Security-Policy"[\s\S]*?content="([^"]*)"/.exec(html)?.[1]
  if (policy === undefined) {
    throw new Error("the document declares no content security policy")
  }
  return policy
}

suite("TmcPanel webview document", () => {
  afterEach(resetPanels)

  test("gives every document its own unguessable nonce", async () => {
    const first = nonceOf(await mountedWebviewHtml())
    const second = nonceOf(await mountedWebviewHtml())

    expect(first).toMatch(/^[\w-]{32}$/)
    expect(second).not.toBe(first)
  })

  test("names no scheme-wide source, so no directive reaches an arbitrary host", async () => {
    const sources = contentSecurityPolicyOf(await mountedWebviewHtml())
      .split(";")
      .flatMap((directive) => directive.trim().split(/\s+/))

    expect(sources).not.toContain("https:")
    expect(sources).not.toContain("http:")
    expect(sources).not.toContain("*")
  })

  test("closes every script tag, so nothing after one is swallowed as its content", async () => {
    const html = await mountedWebviewHtml()

    const opened = html.match(/<script\b/g) ?? []
    expect(opened.length).toBeGreaterThan(0)
    expect(html.match(/<\/script>/g) ?? []).toHaveLength(opened.length)
    expect(html.trimEnd().endsWith("</html>")).toBe(true)
  })

  test("nonces every script and stylesheet, which style-src and script-src require", async () => {
    const html = await mountedWebviewHtml()
    const nonce = nonceOf(html)

    const tags = html.match(/<(?:script|style|link)\b[^>]*>/g) ?? []
    expect(tags.length).toBeGreaterThan(0)
    for (const tag of tags) {
      expect(tag).toContain(`nonce="${nonce}"`)
    }
  })

  test("is granted only the directory the three files it loads live in", async () => {
    const createWebviewPanel = vi.mocked(vscode.window.createWebviewPanel)
    createWebviewPanel.mockClear()
    await mountedWebviewHtml()

    const roots = createWebviewPanel.mock.calls[0]?.[3]?.localResourceRoots
    expect(roots?.map(String)).toEqual([
      String(vscode.Uri.joinPath(vscode.Uri.file("/ext"), "webview-ui/public/build")),
    ])
  })
})

/** The failure a panel is answered with before activation succeeded, remedy included. */
const notInitialized = {
  message: expect.stringContaining("could not start"),
  detailsId: expect.any(String),
  actions: [{ label: "Show Help", command: "tmc.viewInitializationErrorHelp" }],
}

function helpPanel(): Panel {
  return initializationErrorHelpPanel(createMockActionContext(), createMockContext())
}

function targetOf(panel: Panel): { id: number; type: Panel["type"] } {
  return { id: panel.id, type: panel.type }
}

function exerciseSubmissionPanel(): Extract<Panel, { type: "ExerciseSubmission" }> {
  return {
    id: nextPanelId(),
    type: "ExerciseSubmission",
    exerciseId: idOfTmcExercise(1),
    backend: "tmc",
    exerciseName: "part01-01_hello",
    courseTitle: "Python Course",
  }
}

/** A minimal course home view of `course`, standing in for what the host builds of it. */
function courseHomeOf(course: LocalCourseData): CourseHomeView {
  return {
    backend: course.kind,
    title: course.data.title,
    organization: course.data.organization,
    description: null,
    materialUrl: null,
    awardedPoints: course.data.awardedPoints,
    availablePoints: course.data.availablePoints,
    hasSoftDeadlines: false,
    isExamMode: false,
    isDisabled: false,
    isNotEnrolled: false,
    accessLoss: null,
    isOffline: false,
    aiPolicy: null,
    isLoggedIn: true,
    isSessionExpired: false,
    isWorkspaceOpen: false,
    isRestricted: false,
    isAllDone: false,
    hasReachedLastExercise: false,
    failedUpdates: [],
    aiPolicyChange: null,
    newExercises: [],
    updates: [],
    recentlyUpdated: [],
    missingLanguageExtensions: [],
    parts: [],
  }
}

function courseWith(exerciseCount: number, deadline: string | null = null) {
  return tmcLocalCourse({
    exercises: Array.from({ length: exerciseCount }, (_, index) =>
      tmcCourseExercise({
        id: index + 1,
        name: `part01-${String(index).padStart(3, "0")}_exercise`,
        deadline,
        softDeadline: deadline,
      }),
    ),
    availablePoints: exerciseCount,
  })
}

suite("TmcPanel requestCourseDetailsData", () => {
  test("answers the panel that asked with the stored course", async () => {
    const { panel, listener, shown } = await mountCourseDetails(courseDetailsContext())

    await listener({ type: "requestCourseDetailsData", requestId: 1, sourcePanel: shown })

    expect(postedMessages(panel)).toEqual([
      {
        type: "reply",
        target: targetOf(shown),
        requestId: 1,
        outcome: { ok: true, value: courseHomeOf(courseWith(2)) },
      },
    ])
  })

  test("resends the panel with its course after a reload, so it need not ask", async () => {
    const { panel, listener, shown } = await mountCourseDetails(courseDetailsContext())
    await listener({ type: "requestCourseDetailsData", requestId: 1, sourcePanel: shown })
    vi.mocked(panel.webview.postMessage).mockClear()

    await listener({ type: "ready" })

    expect(postedMessages(panel)).toEqual([
      { type: "setPanel", panel: shown, courseHomeView: courseHomeOf(courseWith(2)) },
    ])
  })

  test("sends a panel without its course when the course cannot be read", async () => {
    const actionContext = createMockActionContext({
      startup: { userData: storedCourses(() => Err(new Error("gone"))) },
    })
    const { panel, listener, shown } = await mountCourseDetails(actionContext)
    vi.mocked(panel.webview.postMessage).mockClear()

    await listener({ type: "ready" })

    expect(postedMessages(panel)).toEqual([{ type: "setPanel", panel: shown }])
  })
})

function contextWithChangingCourse(): {
  actionContext: ActionContext
  changed: vscode.EventEmitter<CourseIdentifier | undefined>
  course: { current: LocalCourseData | undefined }
} {
  const changed = new vscode.EventEmitter<CourseIdentifier | undefined>()
  const course: { current: LocalCourseData | undefined } = { current: courseWith(2) }
  const actionContext = createMockActionContext({
    startup: {
      userData: {
        getCourse: () =>
          course.current ? Ok(course.current) : Err(new Error("The course is not stored.")),
        onDidChangeCourses: changed.event,
      } as unknown as UserData,
    },
  })
  return { actionContext, changed, course }
}

suite("TmcPanel keeps Course Details on the stored course", () => {
  test("sends the course again whenever it changes", async () => {
    const { actionContext, changed, course } = contextWithChangingCourse()
    const { panel, shown } = await mountCourseDetails(actionContext)

    course.current = courseWith(3)
    changed.fire(undefined)

    expect(postedMessages(panel)).toEqual([
      { type: "setCourseHomeView", target: targetOf(shown), view: courseHomeOf(courseWith(3)) },
    ])
  })

  test("closes once its course is removed", async () => {
    const { actionContext, changed, course } = contextWithChangingCourse()
    const { panel } = await mountCourseDetails(actionContext)
    const removed = LocalCourseData.getCourseId(courseWith(2))
    course.current = undefined

    changed.fire(removed)

    expect(panel.dispose).toHaveBeenCalled()
  })

  test("sends the view again whenever the Courses view re-renders", async () => {
    const { actionContext } = contextWithChangingCourse()
    const rendered = new vscode.EventEmitter<void>()
    const withTree = {
      ...actionContext,
      coursesTree: { onDidRender: rendered.event } as unknown as CoursesTree,
    }
    const { panel, shown } = await mountCourseDetails(withTree)

    rendered.fire()

    expect(postedMessages(panel)).toEqual([
      { type: "setCourseHomeView", target: targetOf(shown), view: courseHomeOf(courseWith(2)) },
    ])
  })

  test("sends nothing while hidden: the document loaded on reveal asks itself", async () => {
    resetPanels()
    const { actionContext, changed } = contextWithChangingCourse()
    const fake = createFakeWebviewPanel()
    vi.mocked(vscode.window.createWebviewPanel).mockReturnValue(fake.panel)
    TmcPanel.renderSide(createMockContext(), actionContext, {
      id: nextPanelId(),
      type: "CourseDetails",
      courseId: idOfTmcCourse(42),
    })
    await fake.sendReady()
    fake.hide()
    vi.mocked(fake.panel.webview.postMessage).mockClear()

    changed.fire(undefined)

    expect(fake.panel.webview.postMessage).not.toHaveBeenCalled()
  })

  test("a retained screen gets the course on reveal, not while hidden", async () => {
    resetPanels()
    const { actionContext, changed, course } = contextWithChangingCourse()
    const fake = createFakeWebviewPanel({ isRetainedWhenHidden: true })
    vi.mocked(vscode.window.createWebviewPanel).mockReturnValue(fake.panel)
    const shown: CourseDetailsRoute = {
      id: nextPanelId(),
      type: "CourseDetails",
      courseId: idOfTmcCourse(42),
    }
    TmcPanel.renderSide(createMockContext(), actionContext, shown)
    await fake.sendReady()
    fake.hide()
    vi.mocked(fake.panel.webview.postMessage).mockClear()

    course.current = courseWith(3)
    changed.fire(undefined)
    changed.fire(undefined)
    expect(fake.panel.webview.postMessage).not.toHaveBeenCalled()
    fake.revealBlank()

    expect(postedMessages(fake.panel)).toEqual([
      { type: "setCourseHomeView", target: targetOf(shown), view: courseHomeOf(courseWith(3)) },
    ])
  })

  test("sends nothing when another course changed", async () => {
    const { actionContext, changed } = contextWithChangingCourse()
    const { panel } = await mountCourseDetails(actionContext)

    changed.fire(idOfTmcCourse(43))

    expect(postedMessages(panel)).toEqual([])
  })

  test("sends nothing to a panel showing another screen", async () => {
    const { actionContext, changed } = contextWithChangingCourse()
    const { panel } = await mountSidePanel(actionContext)

    changed.fire(undefined)

    expect(postedMessages(panel)).toEqual([])
  })

  test("does not keep the pushed course for a reload, which asks for it anyway", async () => {
    const { actionContext, changed } = contextWithChangingCourse()
    const { panel, listener } = await mountCourseDetails(actionContext)
    changed.fire(undefined)
    vi.mocked(panel.webview.postMessage).mockClear()

    await listener({ type: "ready" })

    expect(postedMessages(panel).map((m) => m.type)).toEqual(["setPanel"])
  })
})

/** Registers the serializer and hands `fake` to it with `state`, as VS Code does on reload. */
async function restore(
  fake: ReturnType<typeof createFakeWebviewPanel>,
  state: unknown,
  actionContext: ActionContext = courseDetailsContext(),
): Promise<void> {
  const register = vi.mocked(vscode.window.registerWebviewPanelSerializer)
  register.mockClear()
  TmcPanel.registerSerializers(createMockContext(), actionContext)
  const serializer = register.mock.calls.find(
    ([viewType]) => viewType === MAIN_PANEL_VIEW_TYPE,
  )?.[1]
  await serializer?.deserializeWebviewPanel(fake.panel, state)
}

suite("TmcPanel main panel restore after a window reload", () => {
  beforeEach(resetPanels)
  afterEach(resetPanels)

  const savedCourseDetails = {
    screen: "CourseDetails:tmc:42",
    route: { type: "CourseDetails", courseId: idOfTmcCourse(42) },
    ui: { scrollY: 120 },
  }

  test("registers a serializer for both panels", () => {
    const register = vi.mocked(vscode.window.registerWebviewPanelSerializer)
    register.mockClear()

    TmcPanel.registerSerializers(createMockContext(), createMockActionContext())

    expect(register.mock.calls.map(([viewType]) => viewType)).toEqual([
      MAIN_PANEL_VIEW_TYPE,
      SIDE_PANEL_VIEW_TYPE,
    ])
  })

  test("a tab restored while activation runs says TestMyCode is starting, then shows its screen", async () => {
    const register = vi.mocked(vscode.window.registerWebviewPanelSerializer)
    register.mockClear()
    const activation = Promise.withResolvers<ActionContext | undefined>()
    TmcPanel.registerSerializers(createMockContext(), activation.promise)
    const serializer = register.mock.calls.find(
      ([viewType]) => viewType === MAIN_PANEL_VIEW_TYPE,
    )?.[1]
    const fake = createFakeWebviewPanel()

    const restoring = serializer?.deserializeWebviewPanel(fake.panel, savedCourseDetails)
    expect(fake.panel.webview.html).toContain("Starting TestMyCode…")
    activation.resolve(courseDetailsContext())
    await restoring

    expect(TmcPanel.mainPanel).toBeDefined()
    expect(fake.panel.webview.html).toContain("Loading TestMyCode…")
  })

  test("a tab restored while activation fails is closed", async () => {
    const register = vi.mocked(vscode.window.registerWebviewPanelSerializer)
    register.mockClear()
    TmcPanel.registerSerializers(createMockContext(), Promise.resolve(undefined))
    const serializer = register.mock.calls.find(
      ([viewType]) => viewType === MAIN_PANEL_VIEW_TYPE,
    )?.[1]
    const fake = createFakeWebviewPanel()

    await serializer?.deserializeWebviewPanel(fake.panel, savedCourseDetails)

    expect(fake.dispose).toHaveBeenCalled()
    expect(TmcPanel.mainPanel).toBeUndefined()
  })

  test("is activated for by package.json", () => {
    const manifest = JSON.parse(
      fs.readFileSync(path.join(__dirname, "..", "..", "..", "package.json"), "utf8"),
    ) as { activationEvents: string[] }

    expect(manifest.activationEvents).toEqual(
      expect.arrayContaining([
        `onWebviewPanel:${MAIN_PANEL_VIEW_TYPE}`,
        `onWebviewPanel:${SIDE_PANEL_VIEW_TYPE}`,
      ]),
    )
  })

  // Without a serializer VS Code restores the panel's editor group empty.
  test("closes a restored submission panel, whose submission is gone", async () => {
    const register = vi.mocked(vscode.window.registerWebviewPanelSerializer)
    register.mockClear()
    TmcPanel.registerSerializers(createMockContext(), createMockActionContext())
    const serializer = register.mock.calls.find(
      ([viewType]) => viewType === SIDE_PANEL_VIEW_TYPE,
    )?.[1]
    const fake = createFakeWebviewPanel()

    await serializer?.deserializeWebviewPanel(fake.panel, undefined)

    expect(fake.dispose).toHaveBeenCalled()
    expect(TmcPanel.sidePanel).toBeUndefined()
  })

  test("closes a submission panel tab restored in the background, which VS Code does not revive", async () => {
    const submission = { input: { viewType: `mainThreadWebview-${SIDE_PANEL_VIEW_TYPE}` } }
    const courseDetails = { input: { viewType: `mainThreadWebview-${MAIN_PANEL_VIEW_TYPE}` } }
    const code = { input: { uri: vscode.Uri.file("/exercise/main.py") } }
    const close = vi.fn(async () => true)
    const initialTabGroups = vscode.window.tabGroups
    Object.defineProperty(vscode.window, "tabGroups", {
      value: { all: [{ tabs: [code, submission] }, { tabs: [courseDetails] }], close },
      configurable: true,
    })
    try {
      TmcPanel.registerSerializers(createMockContext(), createMockActionContext())
      await vi.waitFor(() => expect(close).toHaveBeenCalled())
    } finally {
      Object.defineProperty(vscode.window, "tabGroups", {
        value: initialTabGroups,
        configurable: true,
      })
    }

    expect(close).toHaveBeenCalledExactlyOnceWith([submission])
  })

  // VS Code revives a background tab only once shown, so opening the course home again
  // would otherwise leave two course-home tabs.
  test("replaces a main panel tab restored in the background, in its editor group", async () => {
    TmcPanel.mainPanel?.dispose()
    const restored = {
      input: { viewType: `mainThreadWebview-${MAIN_PANEL_VIEW_TYPE}` },
      group: { viewColumn: vscode.ViewColumn.Two },
    }
    const code = {
      input: { uri: vscode.Uri.file("/exercise/main.py") },
      group: { viewColumn: vscode.ViewColumn.One },
    }
    const close = vi.fn(async () => true)
    const initialTabGroups = vscode.window.tabGroups
    Object.defineProperty(vscode.window, "tabGroups", {
      value: { all: [{ tabs: [code] }, { tabs: [restored] }], close },
      configurable: true,
    })
    const fake = createFakeWebviewPanel()
    const createWebviewPanel = vi.mocked(vscode.window.createWebviewPanel)
    createWebviewPanel.mockClear()
    createWebviewPanel.mockReturnValue(fake.panel)
    try {
      TmcPanel.renderMain(createMockContext(), createMockActionContext(), {
        id: 70,
        type: "CourseDetails",
        courseId: idOfTmcCourse(42),
      })
      await vi.waitFor(() => expect(close).toHaveBeenCalled())
    } finally {
      Object.defineProperty(vscode.window, "tabGroups", {
        value: initialTabGroups,
        configurable: true,
      })
      TmcPanel.mainPanel?.dispose()
    }

    expect(createWebviewPanel).toHaveBeenCalledOnce()
    expect(createWebviewPanel.mock.calls[0]?.[2]).toMatchObject({
      viewColumn: vscode.ViewColumn.Two,
    })
    expect(close).toHaveBeenCalledExactlyOnceWith([restored])
  })

  test("reopens the saved Course Details as the main panel, with a fresh id", async () => {
    const fake = createFakeWebviewPanel()

    await restore(fake, savedCourseDetails)
    await fake.sendReady()

    expect(TmcPanel.mainPanel).toBeDefined()
    expect(fake.panel.webview.options).toMatchObject({ enableScripts: true })
    expect(fake.panel.webview.html).toContain("bundle.js")
    expect(fake.panel.title).toBe("Python Course")
    const [setPanel] = postedMessages(fake.panel) as Extract<
      ExtensionToWebview,
      { type: "setPanel" }
    >[]
    expect(setPanel?.panel).toEqual({
      id: expect.any(Number),
      type: "CourseDetails",
      courseId: idOfTmcCourse(42),
    })
  })

  test("renders later navigation in the restored panel", async () => {
    const fake = createFakeWebviewPanel()
    await restore(fake, savedCourseDetails)
    await fake.sendReady()
    vi.mocked(fake.panel.webview.postMessage).mockClear()

    renderMainPanel(helpPanel())

    expect(postedMessages(fake.panel)).toEqual([
      expect.objectContaining({
        type: "setPanel",
        panel: expect.objectContaining({ type: "ErrorHelp" }),
      }),
    ])
  })

  test("reopens the initialization help even when activation degraded", async () => {
    const fake = createFakeWebviewPanel()

    await restore(
      fake,
      {
        screen: "ErrorHelp:startup",
        route: { type: "ErrorHelp", kind: "startup" },
        ui: {},
      },
      createDegradedContext(),
    )

    expect(fake.dispose).not.toHaveBeenCalled()
    expect(TmcPanel.mainPanel).toBeDefined()
  })

  test("reopens a failure's details as gone, the reload having cleared them", async () => {
    const fake = createFakeWebviewPanel()
    const detailsId = "from-before-the-reload"

    await restore(fake, {
      screen: `ErrorHelp:${detailsId}`,
      route: { type: "ErrorHelp", kind: "operation", detailsId },
      ui: {},
    })
    await fake.sendReady()

    const [setPanel] = postedMessages(fake.panel) as Extract<
      ExtensionToWebview,
      { type: "setPanel" }
    >[]
    expect(setPanel?.panel).toMatchObject({
      type: "ErrorHelp",
      topic: { kind: "operation", detailsId, details: null },
    })
  })

  const unrestorable: [description: string, state: unknown, actionContext?: ActionContext][] = [
    ["a screen that is not reopened", { screen: "App", ui: {} }],
    ["a state bag it cannot read", { panel: "from an older build" }],
    ["no state at all", undefined],
    [
      "a course no longer stored",
      savedCourseDetails,
      createMockActionContext({
        startup: { userData: storedCourses(() => Err(new Error("no such course"))) },
      }),
    ],
    ["a course while activation degraded", savedCourseDetails, createDegradedContext()],
    [
      "the initialization help after a healthy activation",
      { screen: "ErrorHelp:startup", route: { type: "ErrorHelp", kind: "startup" }, ui: {} },
      createMockActionContext(),
    ],
  ]
  for (const [description, state, actionContext] of unrestorable) {
    test(`closes a restored panel naming ${description}`, async () => {
      const fake = createFakeWebviewPanel()

      await restore(fake, state, actionContext)

      expect(fake.dispose).toHaveBeenCalled()
      expect(TmcPanel.mainPanel).toBeUndefined()
    })
  }

  test("closes a restored panel when a main panel is already open", async () => {
    vi.mocked(vscode.window.createWebviewPanel).mockReturnValue(createFakeWebviewPanel().panel)
    renderMainPanel(helpPanel())
    const existing = TmcPanel.mainPanel
    const fake = createFakeWebviewPanel()

    await restore(fake, savedCourseDetails)

    expect(fake.dispose).toHaveBeenCalled()
    expect(TmcPanel.mainPanel).toBe(existing)
  })
})

/** Has the panels show what `submissionViews` reports for the rest of the test. */
function showing(actionContext: ActionContext = submissionContext()): void {
  const subscription = TmcPanel.showSubmissionViews(createMockContext(), actionContext)
  onTestFinished(() => subscription.dispose())
}

suite("TmcPanel results the student asks for", () => {
  beforeEach(() => {
    resetPanels()
    submissionViews.clear()
  })
  afterEach(resetPanels)

  test("opens the panel focused, with its latest view and then the section asked for", async () => {
    const fake = createFakeWebviewPanel()
    const createWebviewPanel = vi.mocked(vscode.window.createWebviewPanel)
    createWebviewPanel.mockClear()
    createWebviewPanel.mockReturnValue(fake.panel)
    showing()
    const shown = exerciseSubmissionPanel()
    const graded = submissionViewFor(shown, "Graded")
    submissionViews.update({ panel: shown, view: graded.view, shouldReopen: false })

    submissionViews.reveal(shown, { name: "history", shouldPaste: false })
    await fake.sendReady()

    expect(createWebviewPanel).toHaveBeenCalledWith(
      "tmc.sidePanel",
      expect.any(String),
      { viewColumn: vscode.ViewColumn.Two, preserveFocus: false },
      expect.anything(),
    )
    expect(postedMessages(fake.panel)).toEqual([
      expect.objectContaining({ type: "setPanel", panel: shown }),
      graded,
      {
        type: "openExerciseSection",
        target: targetOf(shown),
        section: "history",
        serial: expect.any(Number),
        shouldPaste: false,
      },
    ])
  })

  test("numbers each request apart, so a resent one can be told from a new one", async () => {
    const fake = createFakeWebviewPanel()
    vi.mocked(vscode.window.createWebviewPanel).mockReturnValue(fake.panel)
    showing()
    const shown = exerciseSubmissionPanel()
    submissionViews.update({
      panel: shown,
      view: submissionViewFor(shown, "Graded").view,
      shouldReopen: false,
    })
    submissionViews.reveal(shown, { name: "getHelp", shouldPaste: true })
    await fake.sendReady()

    submissionViews.reveal(shown, { name: "getHelp", shouldPaste: true })

    const serials = postedMessages(fake.panel)
      .filter((message) => message.type === "openExerciseSection")
      .map((message) => (message as unknown as { serial: number }).serial)
    expect(serials).toHaveLength(2)
    expect(serials[1]).toBeGreaterThan(serials[0]!)
  })

  test("brings the panel it already shows forward with focus, without reloading it", async () => {
    const fake = createFakeWebviewPanel()
    vi.mocked(vscode.window.createWebviewPanel).mockReturnValue(fake.panel)
    showing()
    const shown = exerciseSubmissionPanel()
    renderSidePanel(shown)
    await fake.sendReady()
    vi.mocked(fake.panel.webview.postMessage).mockClear()

    submissionViews.reveal(shown)

    expect(fake.panel.reveal).toHaveBeenLastCalledWith(undefined, false)
    expect(postedMessages(fake.panel).map(({ type }) => type)).not.toContain("setPanel")
  })

  test("tells which exercise's results are on screen, and none once hidden or closed", () => {
    const fake = createFakeWebviewPanel()
    vi.mocked(vscode.window.createWebviewPanel).mockReturnValue(fake.panel)
    const shown = exerciseSubmissionPanel()

    renderSidePanel(shown)
    expect(submissionViews.shownFor(shown.exerciseId)).toEqual(shown)
    expect(submissionViews.shownFor(idOfTmcExercise(2))).toBeUndefined()

    fake.hide()
    expect(submissionViews.shownFor(shown.exerciseId)).toBeUndefined()

    void fake.reveal()
    expect(submissionViews.shownFor(shown.exerciseId)).toEqual(shown)
    TmcPanel.sidePanel?.dispose()
    expect(submissionViews.shownFor(shown.exerciseId)).toBeUndefined()
  })

  test("shows a panel without a submission as its exercise stands now", async () => {
    const fake = createFakeWebviewPanel()
    vi.mocked(vscode.window.createWebviewPanel).mockReturnValue(fake.panel)
    const passedData = tmcCourseExercise({ id: 1, passed: true, awardedPoints: 1 })
    const passed = makeTmcKind(passedData)
    const course = tmcLocalCourse({ exercises: [passedData] })
    showing(
      createMockActionContext({
        startup: {
          workspaceManager: {
            getExercise: () => ({}),
            onDidChangeExercises: new vscode.EventEmitter<void>().event,
          } as unknown as WorkspaceManager,
          userData: {
            getExercise: () => Ok({ exercise: passed, course }),
            getCourse: () => Ok(course),
            onDidChangeCourses: new vscode.EventEmitter<void>().event,
          } as unknown as UserData,
        },
      }),
    )
    const shown = exerciseSubmissionPanel()
    const stale = standingView(makeTmcKind(tmcCourseExercise({ id: 1, passed: false })), undefined)
    submissionViews.update({ panel: shown, view: stale, shouldReopen: false })

    submissionViews.reveal(shown)
    await fake.sendReady()

    expect(postedMessages(fake.panel)).toContainEqual(
      expect.objectContaining({
        type: "submissionView",
        view: expect.objectContaining({ phase: "standing", headline: "Passed" }),
      }),
    )
  })
})

/** A new course home of course 42. */
function home(): CourseDetailsRoute {
  return { id: nextPanelId(), type: "CourseDetails", courseId: idOfTmcCourse(42) }
}

/** The screen `TmcPanel.mainPanel` shows. */
function mainRoute(): Panel | undefined {
  return (TmcPanel.mainPanel as unknown as { _route: Panel } | undefined)?._route
}

suite("TmcPanel feedback on what runs", () => {
  beforeEach(resetPanels)
  afterEach(resetPanels)

  test("acknowledges a button's action once handled, however long it runs on", async () => {
    const executeCommand = vi.spyOn(vscode.commands, "executeCommand")
    onTestFinished(() => executeCommand.mockRestore())
    const removal = Promise.withResolvers<undefined>()
    executeCommand.mockReturnValue(removal.promise)
    const { panel, listener, shown } = await mountCourseDetails(courseDetailsContext())
    const target = { id: shown.id, type: shown.type }

    const handled = listener({
      type: "courseAction",
      sourcePanel: target,
      actionId: 5,
      action: "removeCourse",
    })
    expect(postedMessages(panel)).toEqual([])
    removal.resolve(undefined)
    await handled

    expect(postedMessages(panel)).toEqual([{ type: "actionSettled", target, actionId: 5 }])
  })

  test("acknowledges Log In to Submit once the login has started, not once it ends", async () => {
    const handlers = stubHandlers()
    const login = Promise.withResolvers<unknown>()
    handlers.openWorkspace.mockReturnValue(login.promise)
    const shown = { ...exerciseSubmissionPanel(), exerciseId: idOfTmcExercise(7) }
    const actionContext = createMockActionContext({
      loggedIn: false,
      startup: {
        workspaceManager: {
          getExercise: () => ({ uri: vscode.Uri.file("/exercises/loops") }),
        } as unknown as WorkspaceManager,
      },
    })
    const { panel, listener } = await mountSidePanel(actionContext, createMockContext(), shown)

    await listener({
      type: "exerciseAction",
      actionId: 3,
      sourcePanel: targetOf(shown),
      action: "logInToSubmit",
    })

    expect(handlers.openWorkspace).toHaveBeenCalledWith("tmc.showMoocLogin")
    expect(postedMessages(panel)).toContainEqual({
      type: "actionSettled",
      target: targetOf(shown),
      actionId: 3,
    })
    login.resolve("loggedIn")
    await vi.waitFor(() =>
      expect(handlers.openWorkspace).toHaveBeenCalledWith(
        "tmc.submitExercise",
        expect.objectContaining({ path: "/exercises/loops" }),
      ),
    )
  })

  test("tells every screen what runs, and a reloaded one again", async () => {
    const fake = createFakeWebviewPanel()
    vi.mocked(vscode.window.createWebviewPanel).mockReturnValue(fake.panel)
    const shown = home()
    TmcPanel.renderMain(createMockContext(), courseDetailsContext(), shown)
    await fake.sendReady()
    vi.mocked(fake.panel.webview.postMessage).mockClear()

    const refresh = holdAction({
      key: ActionKeys.global("backgroundRefresh"),
      label: "Refreshing courses",
      feedback: { kind: "background" },
      whenRunning: "reject",
      doneLabel: "Courses refreshed",
    })
    const running = runningActionMessages(fake.panel)
    vi.mocked(fake.panel.webview.postMessage).mockClear()
    await fake.sendReady()
    const resent = runningActionMessages(fake.panel)
    await refresh.finish()

    const refreshing = {
      key: "backgroundRefresh",
      label: "Refreshing courses",
      isCancellable: false,
    }
    expect(running).toEqual([{ type: "runningActions", actions: [refreshing], finished: [] }])
    expect(resent).toEqual([{ type: "runningActions", actions: [refreshing], finished: [] }])
    expect(runningActionMessages(fake.panel).at(-1)).toEqual({
      type: "runningActions",
      actions: [],
      finished: [{ key: "backgroundRefresh", announcement: "Courses refreshed" }],
    })
  })

  test("showing the course home it shows again keeps the screen, and what runs on it", async () => {
    const fake = createFakeWebviewPanel()
    vi.mocked(vscode.window.createWebviewPanel).mockReturnValue(fake.panel)
    const shown = home()
    renderMainPanel(shown)
    await fake.sendReady()
    vi.mocked(fake.panel.webview.postMessage).mockClear()

    renderMainPanel({ ...shown, id: nextPanelId() })

    expect(postedMessages(fake.panel)).toEqual([])
    expect(mainRoute()?.id).toBe(shown.id)
    expect(fake.panel.reveal).toHaveBeenCalled()
  })

  test("a login started while the course home is hidden closes once done", async () => {
    const fake = createFakeWebviewPanel()
    vi.mocked(vscode.window.createWebviewPanel).mockReturnValue(fake.panel)
    const actionContext = courseDetailsContext()
    const subscription = TmcPanel.showLoginScreens(createMockContext(), actionContext)
    onTestFinished(() => subscription.dispose())
    TmcPanel.renderMain(createMockContext(), actionContext, home())
    fake.hide()

    const login = loginScreens.open({}, { phase: "requestingCode" })
    loginScreens.close(login)

    expect(fake.dispose).toHaveBeenCalled()
  })

  test("a login started over a course home goes back to that course once done", async () => {
    const fake = createFakeWebviewPanel()
    vi.mocked(vscode.window.createWebviewPanel).mockReturnValue(fake.panel)
    const actionContext = courseDetailsContext()
    const subscription = TmcPanel.showLoginScreens(createMockContext(), actionContext)
    onTestFinished(() => subscription.dispose())
    const shown = home()
    TmcPanel.renderMain(createMockContext(), actionContext, shown)

    const login = loginScreens.open({}, { phase: "requestingCode" })
    expect(mainRoute()?.type).toBe("Login")
    loginScreens.close(login)

    expect(fake.dispose).not.toHaveBeenCalled()
    expect(mainRoute()).toEqual({ ...shown, id: expect.any(Number) })
    expect(mainRoute()?.id).not.toBe(shown.id)
  })
})
