import * as vscode from "vscode"

import type { SidebarExerciseStatus } from "../../shared/lib"
import { LocalCourseExercise } from "../../shared/lib"
import type { WorkspaceExercise } from "../api/workspaceManager"
import type WorkspaceManager from "../api/workspaceManager"
import type { UserData } from "../config/userdata"
import { getExerciseIncludingClosedChapters } from "../config/userdata"
import { downloadStatusOf, exerciseViewOf, removedFromCourse } from "./courseViewModel"
import type { Standing } from "./exerciseStanding"
import { standingOf } from "./exerciseStanding"
import { updateablesRegistry } from "./updateablesRegistry"

/** Subscribes `refresh` to one source of state the markers derive from. */
export type RefreshTrigger = (refresh: () => void) => unknown

/** How long a burst of changes, such as one per downloaded exercise, is gathered into one refresh. */
const REFRESH_DELAY_MS = 50

interface Marker {
  badge: string
  color?: string
}

/** One marker per standing, in the shapes of the sidebar's `ExerciseStatusIcon`. */
const MARKERS: Record<SidebarExerciseStatus, Marker> = {
  notStarted: { badge: "○", color: "descriptionForeground" },
  inProgress: { badge: "◐" },
  testsPass: { badge: "✓" },
  grading: { badge: "⟳" },
  passed: { badge: "⬤", color: "charts.green" },
  closed: { badge: "⊘" },
  inReview: { badge: "◎" },
  downloading: { badge: "↓" },
  downloadFailed: { badge: "!", color: "editorWarning.foreground" },
  browserOnly: { badge: "↗", color: "descriptionForeground" },
  removed: { badge: "ⓘ" },
}

/** The Explorer marker for an exercise folder in `standing`. */
export function decorationOf(standing: Standing): vscode.FileDecoration {
  const { badge, color } = MARKERS[standing.status]
  return new vscode.FileDecoration(
    badge,
    standing.sentence,
    color ? new vscode.ThemeColor(color) : undefined,
  )
}

/** Marks every exercise folder in the Explorer with the standing the sidebar shows for it. */
export default class ExerciseDecorationProvider
  implements vscode.Disposable, vscode.FileDecorationProvider
{
  public onDidChangeFileDecorations: vscode.Event<vscode.Uri | vscode.Uri[] | undefined>

  private _eventEmiter: vscode.EventEmitter<vscode.Uri | vscode.Uri[] | undefined>
  private _pendingRefresh: ReturnType<typeof setTimeout> | undefined

  /**
   * @param refreshTriggers Every source of state a standing derives from; any of them firing
   * refreshes all markers.
   */
  public constructor(
    private readonly userData: UserData,
    private readonly workspaceManager: WorkspaceManager,
    refreshTriggers: readonly RefreshTrigger[] = [],
  ) {
    this._eventEmiter = new vscode.EventEmitter()
    this.onDidChangeFileDecorations = this._eventEmiter.event
    for (const subscribe of refreshTriggers) {
      subscribe(() => this.refreshAll())
    }
  }

  public dispose(): void {
    clearTimeout(this._pendingRefresh)
    this._eventEmiter.dispose()
  }

  public provideFileDecoration(uri: vscode.Uri): vscode.ProviderResult<vscode.FileDecoration> {
    const exercise = this.workspaceManager.getExerciseByPath(uri)
    if (!exercise) {
      return
    }
    return decorationOf(this._standingOf(exercise))
  }

  /** Refreshes the decorations of `exercises`; needs prior `registerFileDecorationProvider`. */
  public updateDecorationsForExercises(...exercises: readonly WorkspaceExercise[]): void {
    this._eventEmiter.fire(exercises.map((x) => x.uri))
  }

  /** Refreshes every marker, batching a burst of calls into one. */
  public refreshAll(): void {
    clearTimeout(this._pendingRefresh)
    this._pendingRefresh = setTimeout(() => {
      this._pendingRefresh = undefined
      this._eventEmiter.fire(undefined)
    }, REFRESH_DELAY_MS)
  }

  private _standingOf(exercise: WorkspaceExercise): Standing {
    const stored = getExerciseIncludingClosedChapters(this.userData, exercise.id)
    const now = new Date()
    if (stored.err) {
      return standingOf(removedFromCourse(exercise), now)
    }
    const { course, exercise: storedExercise } = stored.val
    const view = exerciseViewOf(
      storedExercise,
      course,
      LocalCourseExercise.getDisplayName(course, storedExercise),
      {
        onDisk: exercise,
        isRemoved: updateablesRegistry.isRemoved(exercise.id),
        isNew: false,
        isUpdateable: false,
        downloadStatus: downloadStatusOf(exercise.id),
        now,
      },
    )
    return standingOf(view, now)
  }
}
