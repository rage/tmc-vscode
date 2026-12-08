import * as vscode from "vscode"

import type { CourseIdentifier, ExerciseIdentifier } from "../../shared/lib"
import {
  CourseIdentifier as CourseIdentifierNs,
  ExerciseIdentifier as ExerciseIdentifierNs,
} from "../../shared/lib"

/**
 * New exercises downloaded without the student asking, per course, until the student dismisses
 * the sidebar's notice of them: the download takes them off the course's new-exercise list, and
 * the notice is how the student learns of them. In memory, as `recentUpdates`.
 */
class DownloadedNewExercises {
  private readonly _byCourse = new Map<string, ExerciseIdentifier[]>()
  private readonly _changed = new vscode.EventEmitter<void>()

  /** Fires after {@link add} or {@link dismiss}. */
  public readonly onDidChange = this._changed.event

  public get(courseId: CourseIdentifier): ExerciseIdentifier[] {
    return this._byCourse.get(CourseIdentifierNs.key(courseId)) ?? []
  }

  public add(courseId: CourseIdentifier, exerciseIds: readonly ExerciseIdentifier[]): void {
    if (exerciseIds.length === 0) {
      return
    }
    const key = CourseIdentifierNs.key(courseId)
    const byKey = new Map(
      [...(this._byCourse.get(key) ?? []), ...exerciseIds].map((id) => [
        ExerciseIdentifierNs.key(id),
        id,
      ]),
    )
    this._byCourse.set(key, [...byKey.values()])
    this._changed.fire()
  }

  public dismiss(courseId: CourseIdentifier): void {
    if (this._byCourse.delete(CourseIdentifierNs.key(courseId))) {
      this._changed.fire()
    }
  }
}

export const downloadedNewExercises = new DownloadedNewExercises()
