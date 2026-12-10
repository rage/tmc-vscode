import * as vscode from "vscode"

import type {
  CourseIdentifier,
  ExerciseIdentifier as ExerciseId,
  FinishedAction,
  Panel,
  SidebarNotice,
  SidebarPanel,
  SidebarState,
} from "../../../shared/lib"
import {
  CourseIdentifier as CourseIdentifierNs,
  CourseIdentifierSchema,
  ExerciseIdentifier,
  LocalCourseData,
  LocalCourseExercise,
} from "../../../shared/lib"
import type { ActionContext, ReadyActionContext } from "../../actions/types"
import { isReady } from "../../actions/types"
import type { WorkspaceExercise } from "../../api/workspaceManager"
import { messageHandlers } from "../../panels/handlers"
import { postMessageToWebview } from "../../panels/panel"
import type { PanelHost, PanelMessage } from "../../panels/router"
import { dispatch } from "../../panels/router"
import { nextPanelId } from "../../panels/routes"
import { TmcPanel, webviewContent, webviewOptions } from "../../panels/TmcPanel"
import { toWebviewError } from "../../panels/webviewError"
import { cliFolder, HOUR_MS, Logger, MINUTE_MS, parseDate } from "../../utilities"
import { actionRegistry } from "../actionRegistry"
import { backendReachability } from "../backendReachability"
import { downloadedNewExercises } from "../downloadedNewExercises"
import { downloadFailures } from "../downloadFailures"
import { failedUpdates } from "../failedUpdates"
import { lastExerciseReached } from "../lastExerciseReached"
import { recentPolicyChanges } from "../recentPolicyChanges"
import { recentUpdates } from "../recentUpdates"
import { shownCourseHome } from "../shownCourseHome"
import { submissionViews } from "../submissionViews"
import { updateablesRegistry } from "../updateablesRegistry"
import type { SidebarSelection } from "./sidebarState"
import { buildSidebarState } from "./sidebarState"
import { SIDEBAR_VIEW_ID } from "./viewId"

/** How long a burst of changes, such as one per downloaded exercise, is gathered into one render. */
const RENDER_DELAY_MS = 50

const WEBVIEW_NAME = "sidebar"

/** How long after a deadline to render, so the render sees it as passed. */
const DEADLINE_TICK_SLACK_MS = 500

const PICKED_COURSE_KEY = "sidebarPickedCourse"

/** How many failure notices the list holds; older ones drop off. */
const MAX_FAILURES = 3

let nextFailureSerial = 1

interface SidebarFailure {
  courseId: CourseIdentifier
  /** What failed, as `FailureSink.clear` names it. */
  operation: string
  notice: Extract<SidebarNotice, { kind: "failure" }>
}

/**
 * The TestMyCode sidebar: one webview view showing the current exercise, the course and its
 * exercises, built from the host's state on every change.
 *
 * Registered before activation, so the view can show "starting", and a light activation can
 * turn its first showing into the full one (see {@link whenShown}).
 */
export class SidebarView implements vscode.WebviewViewProvider, vscode.Disposable {
  private _view: vscode.WebviewView | undefined
  /** The screen the view's document shows; a new id per document, as for a panel. */
  private _panel: SidebarPanel = { id: nextPanelId(), type: "Sidebar" }
  private _actionContext: ActionContext | undefined
  private _memento: vscode.Memento | undefined
  /** The course picked since this window loaded; see {@link pickCourse}. */
  private _sessionPick: CourseIdentifier | undefined
  private _failures: SidebarFailure[] = []
  private _lastExercise: WorkspaceExercise | undefined
  private _isWebviewReady = false
  /** An exercise to scroll to and focus once the document shows the course it is in. */
  private _pendingReveal: ExerciseId | undefined
  /** The state the document last got, so a change event that alters nothing posts nothing. */
  private _postedState: string | undefined
  private _pendingRender: ReturnType<typeof setTimeout> | undefined
  private _deadlineTick: ReturnType<typeof setTimeout> | undefined
  private _finishedActions: FinishedAction[] = []
  private _onShown: (() => void) | undefined
  private readonly _viewDisposables: vscode.Disposable[] = []
  private readonly _visibilityChanged = new vscode.EventEmitter<void>()
  /** Fires when the view comes into sight or goes out of it. */
  public readonly onDidChangeVisibility = this._visibilityChanged.event
  private readonly _disposables: vscode.Disposable[]

  private constructor(private readonly _extensionContext: vscode.ExtensionContext) {
    this._disposables = [
      this._visibilityChanged,
      actionRegistry.onDidFinish((finished) => this._finishedActions.push(finished)),
      actionRegistry.onDidChange(() => this._postRunningActions()),
    ]
  }

  /** Registers the view's provider; call once, before activation. */
  public static register(extensionContext: vscode.ExtensionContext): SidebarView {
    const sidebar = new SidebarView(extensionContext)
    registered = sidebar
    sidebar._disposables.push(
      // Not retained: the host keeps every piece of state and resends it to a new document.
      vscode.window.registerWebviewViewProvider(SIDEBAR_VIEW_ID, sidebar, {
        webviewOptions: { retainContextWhenHidden: false },
      }),
    )
    return sidebar
  }

  /**
   * Sets what the view is drawn from once activation has built it, and follows its changes.
   * Call once.
   *
   * @param memento Keeps the course picked in this window across reloads: the window's own.
   */
  public setActionContext(actionContext: ActionContext, memento: vscode.Memento): void {
    this._actionContext = actionContext
    this._memento = memento
    const refresh = (): void => this.refresh()
    actionContext.authState.subscribe(refresh)
    if (isReady(actionContext)) {
      const { userData, workspaceManager } = actionContext.startup
      this._lastExercise = workspaceManager.activeExercise
      this._disposables.push(
        userData.onDidChangeCourses(refresh),
        workspaceManager.onDidChangeExercises(refresh),
        downloadFailures.onDidChange(refresh),
        // Downloads and folder operations in flight show on their rows.
        actionRegistry.onDidChange(refresh),
        updateablesRegistry.onDidChange(refresh),
        backendReachability.onDidChange(refresh),
        recentUpdates.onDidChange(refresh),
        downloadedNewExercises.onDidChange(refresh),
        failedUpdates.onDidChange(refresh),
        recentPolicyChanges.onDidChange(refresh),
        lastExerciseReached.onDidChange(refresh),
        submissionViews.onDidUpdate(refresh),
        submissionViews.onDidClear(refresh),
        vscode.extensions.onDidChange(refresh),
        vscode.workspace.onDidGrantWorkspaceTrust(refresh),
        vscode.workspace.onDidChangeWorkspaceFolders(refresh),
        vscode.workspace.onDidChangeConfiguration((event) => {
          if (event.affectsConfiguration("testMyCode")) {
            refresh()
          }
        }),
        vscode.window.onDidChangeActiveTextEditor(() => {
          const active = workspaceManager.activeExercise
          if (active) {
            this._lastExercise = active
            refresh()
          }
        }),
        shownCourseHome.onDidFail(({ courseId, headline, error, tone }) => {
          const webviewError = error ? toWebviewError(error) : { message: headline }
          this._failures = [
            ...this._failures.filter(
              (failure) =>
                failure.operation !== headline ||
                !CourseIdentifierNs.equals(failure.courseId, courseId),
            ),
            {
              courseId,
              operation: headline,
              notice: {
                kind: "failure" as const,
                serial: nextFailureSerial++,
                text:
                  error && tone === "error"
                    ? `${headline} ${webviewError.message}`
                    : webviewError.message,
                tone,
                detailsId: webviewError.detailsId ?? null,
                ...(webviewError.actions ? { actions: webviewError.actions } : {}),
              },
            },
          ].slice(-MAX_FAILURES)
          refresh()
        }),
        shownCourseHome.onDidClearFailures(({ courseId, operation }) => {
          this._failures = this._failures.filter(
            (failure) =>
              !(
                CourseIdentifierNs.equals(failure.courseId, courseId) &&
                failure.operation === operation
              ),
          )
          refresh()
        }),
      )
    }
    this.refresh()
  }

  /** Runs `callback` once the view has been shown, at once if it already has. */
  public whenShown(callback: () => void): void {
    if (this._view) {
      callback()
    } else {
      this._onShown = callback
    }
  }

  /** Whether the student can see the view now. */
  public get isVisible(): boolean {
    return this._view?.visible ?? false
  }

  /** The course the sidebar shows, as the last render found it. */
  public get shownCourse(): CourseIdentifier | undefined {
    return this._shownCourse
  }

  private _shownCourse: CourseIdentifier | undefined

  /** Takes back the failure notice `serial`. */
  public dismissFailure(serial: number): void {
    this._failures = this._failures.filter((failure) => failure.notice.serial !== serial)
    this.refresh()
  }

  /**
   * Shows `courseId` in the sidebar until the student picks another. Outside a course workspace
   * the pick outlasts a reload; in one, a reload shows the workspace's own course again.
   */
  public async pickCourse(courseId: CourseIdentifier): Promise<void> {
    this._sessionPick = courseId
    if (!this._isCourseWorkspace()) {
      await this._memento?.update(PICKED_COURSE_KEY, courseId)
    }
    this.refresh()
  }

  private _isCourseWorkspace(): boolean {
    return this._readyContext()?.startup.workspaceManager.activeCourse !== undefined
  }

  private _readyContext(): ReadyActionContext | undefined {
    const actionContext = this._actionContext
    return actionContext && isReady(actionContext) ? actionContext : undefined
  }

  /** Opens or closes every part of the list. */
  public setAllPartsOpen(isOpen: boolean): void {
    this._post({ type: "sidebarPartsOpen", target: this._panel, isOpen })
  }

  /**
   * Shows `exerciseId`'s course in the sidebar, then opens the sidebar on that exercise's row,
   * focused.
   */
  public async revealExercise(courseId: CourseIdentifier, exerciseId: ExerciseId): Promise<void> {
    this._pendingReveal = exerciseId
    await this.pickCourse(courseId)
    await this.reveal({ isFocused: true })
    this._flushReveal()
  }

  /** Posts the pending reveal once the rendered state is the document's, which a render follows. */
  private _flushReveal(): void {
    const exerciseId = this._pendingReveal
    if (exerciseId && this._view && this._isWebviewReady && this._pendingRender === undefined) {
      this._pendingReveal = undefined
      this._post({ type: "sidebarRevealExercise", target: this._panel, exerciseId })
    }
  }

  /** Opens the sidebar, leaving the focus where it is unless `isFocused`. */
  public async reveal({ isFocused = false }: { isFocused?: boolean } = {}): Promise<void> {
    if (this._view && !isFocused) {
      this._view.show(true)
      return
    }
    await vscode.commands.executeCommand(
      isFocused ? `${SIDEBAR_VIEW_ID}.focus` : "workbench.view.extension.tmc",
    )
  }

  public resolveWebviewView(view: vscode.WebviewView): void {
    vscode.Disposable.from(...this._viewDisposables.splice(0)).dispose()
    this._view = view
    this._isWebviewReady = false
    this._panel = { id: nextPanelId(), type: "Sidebar" }
    view.webview.options = webviewOptions(this._extensionContext.extensionUri)
    view.webview.html = webviewContent(view.webview, this._extensionContext.extensionUri)
    const handlers = {
      ...messageHandlers,
      ready: { requiresReady: false, handle: () => this._onReady() },
    } as const
    this._viewDisposables.push(
      view.webview.onDidReceiveMessage((message: unknown) => {
        const actionContext = this._actionContext
        if (actionContext) {
          return dispatch(handlers, message, { host: this._host(), actionContext })
        }
        // Before activation only the document's own transport works.
        if (isReadyMessage(message)) {
          this._onReady()
        }
        return undefined
      }),
      // A hidden view's document is destroyed; the one VS Code loads on reveal sends "ready".
      view.onDidChangeVisibility(() => {
        if (!view.visible) {
          this._isWebviewReady = false
        }
        this._recordShown()
        this._visibilityChanged.fire()
      }),
      view.onDidDispose(() => {
        if (this._view === view) {
          this._view = undefined
          this._isWebviewReady = false
          this._recordShown()
          this._visibilityChanged.fire()
        }
      }),
    )
    this._visibilityChanged.fire()
    const onShown = this._onShown
    this._onShown = undefined
    onShown?.()
  }

  /** Re-renders the view once per burst of calls, if its document is there to show it. */
  public refresh(): void {
    this._pendingRender ??= setTimeout(() => this._render(), RENDER_DELAY_MS)
  }

  public dispose(): void {
    clearTimeout(this._pendingRender)
    clearTimeout(this._deadlineTick)
    vscode.Disposable.from(...this._viewDisposables, ...this._disposables).dispose()
  }

  private _render(): void {
    this._pendingRender = undefined
    if (!this._view || !this._isWebviewReady) {
      return
    }
    const state = this._state()
    const posted = JSON.stringify(state)
    if (posted !== this._postedState) {
      this._postedState = posted
      this._post({ type: "sidebarState", target: this._panel, state })
    }
    this._flushReveal()
  }

  private _state(): SidebarState {
    try {
      const now = new Date()
      const state = buildSidebarState(this._actionContext, this._selection(), now)
      this._shownCourse = state.screen === "course" ? state.course.id : undefined
      this._recordShown()
      this._scheduleDeadlineTick(now)
      return state
    } catch (error) {
      Logger.error("Could not build the sidebar's state", error)
      return { screen: "degraded" }
    }
  }

  /** Renders again when the soonest deadline passes, or a relative time shown goes stale. */
  private _scheduleDeadlineTick(now: Date): void {
    clearTimeout(this._deadlineTick)
    this._deadlineTick = undefined
    const actionContext = this._readyContext()
    if (!actionContext) {
      return
    }
    const untilSoonest = Math.min(
      ...actionContext.startup.userData
        .getCourses()
        .flatMap((course) => LocalCourseData.getExercises(course))
        .flatMap((exercise) => [
          exercise.data.deadline,
          LocalCourseExercise.getSoftDeadline(exercise),
        ])
        .map((deadline) => (deadline ? (parseDate(deadline)?.getTime() ?? 0) : 0) - now.getTime())
        .filter((until) => until > 0),
    )
    if (!Number.isFinite(untilSoonest)) {
      return
    }
    // Within the hour the hint counts minutes; further off, hours or days.
    const staleAfter = untilSoonest < HOUR_MS ? MINUTE_MS : HOUR_MS
    this._deadlineTick = setTimeout(
      () => this.refresh(),
      Math.min(untilSoonest + DEADLINE_TICK_SLACK_MS, staleAfter),
    )
  }

  private _selection(): SidebarSelection {
    this._dropFailuresOfUnreachableCourses()
    const stored = this._isCourseWorkspace()
      ? undefined
      : CourseIdentifierSchema.safeParse(this._memento?.get(PICKED_COURSE_KEY))
    const workspaceManager = this._readyContext()?.startup.workspaceManager
    const active = workspaceManager?.activeExercise
    const last = this._lastExercise
    // The last exercise only while its folder is still in the workspace.
    const isLastOnDisk =
      last !== undefined &&
      workspaceManager
        ?.getExercises()
        .some((exercise) => ExerciseIdentifier.key(exercise.id) === ExerciseIdentifier.key(last.id))
    return {
      pickedCourse: this._sessionPick ?? (stored?.success ? stored.data : undefined),
      currentExercise: active ?? (isLastOnDisk ? last : undefined),
      failures: this._failures,
    }
  }

  /**
   * Forgets the failures of a course out of reach, whose own notice says why and clears once it
   * is back; a failure found before the refresh that found the loss would outlive it.
   */
  private _dropFailuresOfUnreachableCourses(): void {
    const actionContext = this._readyContext()
    if (!actionContext) {
      return
    }
    const { userData } = actionContext.startup
    this._failures = this._failures.filter((failure) => {
      const course = userData.getCourse(failure.courseId)
      return !(
        course.ok &&
        (LocalCourseData.getAccessLoss(course.val) || LocalCourseData.isNotEnrolled(course.val))
      )
    })
  }

  /** Tells {@link shownCourseHome} which course is on screen here. */
  private _recordShown(): void {
    shownCourseHome.set(this.isVisible ? this._shownCourse : undefined)
  }

  private _onReady(): void {
    const view = this._view
    if (!view) {
      return
    }
    this._isWebviewReady = true
    clearTimeout(this._pendingRender)
    this._pendingRender = undefined
    const state = this._state()
    this._postedState = JSON.stringify(state)
    postMessageToWebview(
      view.webview,
      { type: "setPanel", panel: this._panel, sidebarState: state },
      WEBVIEW_NAME,
    )
    this._finishedActions = []
    if (actionRegistry.running.length > 0) {
      this._postRunningActions()
    }
    this._flushReveal()
  }

  private _post(message: PanelMessage): void {
    if (this._view && this._isWebviewReady) {
      postMessageToWebview(this._view.webview, message, WEBVIEW_NAME)
    }
  }

  private _postRunningActions(): void {
    if (!this._view || !this._isWebviewReady) {
      return
    }
    const finished = this._finishedActions
    this._finishedActions = []
    postMessageToWebview(
      this._view.webview,
      { type: "runningActions", actions: actionRegistry.snapshot(), finished },
      WEBVIEW_NAME,
    )
  }

  private _host(): PanelHost {
    const currentPanel = (): Panel => this._panel
    const isVisible = (): boolean => this.isVisible
    return {
      name: WEBVIEW_NAME,
      cliFolder: cliFolder(this._extensionContext),
      get route() {
        return currentPanel()
      },
      get isVisible() {
        return isVisible()
      },
      post: (message) => this._post(message),
      closeSidePanel: () => TmcPanel.sidePanel?.dispose(),
      close: () => {},
      showBeside: (route) => {
        if (this._actionContext) {
          TmcPanel.renderBeside(this._extensionContext, this._actionContext, route, undefined)
        }
      },
    }
  }
}

let registered: SidebarView | undefined

/** The sidebar {@link SidebarView.register} registered, for its message handlers. */
export function registeredSidebar(): SidebarView | undefined {
  return registered
}

function isReadyMessage(message: unknown): boolean {
  return (
    typeof message === "object" && message !== null && "type" in message && message.type === "ready"
  )
}
