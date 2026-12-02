import * as vscode from "vscode"

import type { CourseIdentifier, ExerciseIdentifier } from "../../shared/lib"
import type Dialog from "../api/dialog"
import type { FractionProgress, ProgressLocation } from "../api/dialog"
import type { ActionRegistry, ActionScreen, RunningAction } from "./actionRegistry"

/** What tells whether the screen of an action is in sight. */
export interface ActionScreens {
  isCourseHomeVisible: (courseId: CourseIdentifier) => boolean
  isResultsVisible: (exerciseId: ExerciseIdentifier) => boolean
  isCoursesViewVisible: () => boolean
  /** Fires whenever any of the above may have changed. */
  onDidChange: vscode.Event<unknown>
}

/** No screen is in sight: what a window that is still starting has. */
export const NO_SCREENS: ActionScreens = {
  isCourseHomeVisible: () => false,
  isResultsVisible: () => false,
  isCoursesViewVisible: () => false,
  onDidChange: () => ({ dispose: () => {} }),
}

/** How long an action runs before its native progress shows; a quicker one would only flicker. */
export const FEEDBACK_DELAY_MS = 300

/**
 * How long an action's screen must stay out of sight before its notification shows: a submit
 * opens its results screen a moment after it starts.
 */
export const HIDDEN_SCREEN_DELAY_MS = 1000

interface OpenProgress {
  location: ProgressLocation
  isCancellable: boolean
  update: (action: RunningAction) => void
  close: () => void
}

interface DueProgress {
  location: ProgressLocation
  timer: ReturnType<typeof setTimeout>
}

/**
 * Shows each running action's native progress as its feedback asks: a notification or a view's
 * progress bar once it has run {@link FEEDBACK_DELAY_MS}, and for one its screen draws, a
 * notification while that screen is out of sight. Never while the action asks the student
 * something. A cancellable action's notification has Cancel.
 */
export class ActionProgress implements vscode.Disposable {
  private readonly _open = new Map<RunningAction, OpenProgress>()
  private readonly _due = new Map<RunningAction, DueProgress>()
  private readonly _subscriptions: vscode.Disposable[]
  private _screens: ActionScreens = NO_SCREENS
  private _screenSubscription: vscode.Disposable | undefined

  public constructor(
    private readonly _dialog: Pick<Dialog, "progressNotification">,
    private readonly _registry: Pick<ActionRegistry, "running" | "onDidChange" | "cancel">,
  ) {
    this._subscriptions = [_registry.onDidChange(() => this._sync())]
    this._sync()
  }

  /**
   * Follows the visibility of `screens`, in place of no screen being in sight, until the returned
   * disposable is disposed.
   */
  public watchScreens(screens: ActionScreens): vscode.Disposable {
    this._screenSubscription?.dispose()
    this._screens = screens
    this._screenSubscription = screens.onDidChange(() => this._sync())
    this._sync()
    return {
      dispose: () => {
        if (this._screens === screens) {
          this._screenSubscription?.dispose()
          this._screenSubscription = undefined
          this._screens = NO_SCREENS
        }
      },
    }
  }

  public dispose(): void {
    vscode.Disposable.from(...this._subscriptions).dispose()
    this._screenSubscription?.dispose()
    for (const { timer } of this._due.values()) {
      clearTimeout(timer)
    }
    this._due.clear()
    for (const progress of this._open.values()) {
      progress.close()
    }
    this._open.clear()
  }

  private _sync(): void {
    const running = new Set(this._registry.running)
    for (const [action, progress] of this._open) {
      if (!running.has(action) || !isSameLocation(this._locationOf(action), progress.location)) {
        progress.close()
        this._open.delete(action)
      } else if (progress.isCancellable !== action.isCancellable) {
        // VS Code fixes a notification's Cancel button when it opens.
        progress.close()
        this._open.set(action, this._show(action, progress.location))
      }
    }
    for (const [action, due] of this._due) {
      if (!running.has(action) || !isSameLocation(this._locationOf(action), due.location)) {
        clearTimeout(due.timer)
        this._due.delete(action)
      }
    }
    for (const action of running) {
      const open = this._open.get(action)
      const location = this._locationOf(action)
      if (open) {
        open.update(action)
      } else if (location !== undefined && !this._due.has(action)) {
        const delay = action.feedback.kind === "screen" ? HIDDEN_SCREEN_DELAY_MS : FEEDBACK_DELAY_MS
        const timer = setTimeout(() => {
          this._due.delete(action)
          this._open.set(action, this._show(action, location))
        }, delay)
        this._due.set(action, { location, timer })
      }
    }
  }

  /** Where `action`'s progress shows now, if anywhere. */
  private _locationOf(action: RunningAction): ProgressLocation | undefined {
    if (action.isAsking) {
      return undefined
    }
    switch (action.feedback.kind) {
      case "notification":
        return vscode.ProgressLocation.Notification
      case "view":
        return { viewId: action.feedback.viewId }
      case "screen":
        return this._isOnScreen(action.feedback.screen)
          ? undefined
          : vscode.ProgressLocation.Notification
      case "statusBar":
      case "background":
        return undefined
    }
  }

  private _isOnScreen(screen: ActionScreen): boolean {
    switch (screen.kind) {
      case "courseHome":
        return this._screens.isCourseHomeVisible(screen.courseId)
      case "results":
        return this._screens.isResultsVisible(screen.exerciseId)
      case "coursesView":
        return this._screens.isCoursesViewVisible()
      case "testResults":
        return false
    }
  }

  private _show(action: RunningAction, location: ProgressLocation): OpenProgress {
    const closed = Promise.withResolvers<void>()
    let progress: vscode.Progress<FractionProgress> | undefined
    let shown = { label: action.label, fraction: action.fraction }
    const report = (): void =>
      progress?.report({ message: shown.label, fraction: shown.fraction ?? 0 })
    void this._dialog.progressNotification(
      action.label,
      async (started, token) => {
        progress = started
        report()
        const cancelling = token.onCancellationRequested(() => this._registry.cancel(action.key))
        await closed.promise
        cancelling.dispose()
      },
      { location, cancellable: action.isCancellable },
    )
    return {
      location,
      isCancellable: action.isCancellable,
      update: ({ label, fraction }) => {
        if (label !== shown.label || fraction !== shown.fraction) {
          shown = { label, fraction }
          report()
        }
      },
      close: () => closed.resolve(),
    }
  }
}

function isSameLocation(a: ProgressLocation | undefined, b: ProgressLocation): boolean {
  if (typeof a === "object" && typeof b === "object") {
    return a.viewId === b.viewId
  }
  return a === b
}
