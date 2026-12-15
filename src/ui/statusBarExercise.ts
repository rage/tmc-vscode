import * as vscode from "vscode"

import type {
  LocalCourseData,
  LocalCourseExercise,
  MoocExerciseChapter,
  SubmitRefusal,
} from "../../shared/lib"
import {
  arePointsHeldForReview,
  ExerciseIdentifier,
  submitRefusalIcon,
  submitRefusalLabel,
  submitRefusalOf,
  PENDING_REVIEW_ICONS,
  PENDING_REVIEW_LABELS,
  triesLeftText,
} from "../../shared/lib"
import type WorkspaceManager from "../api/workspaceManager"
import type { WorkspaceExercise } from "../api/workspaceManager"
import { displayNameOf } from "../api/workspaceManager"
import type { UserData } from "../config/userdata"
import { getExerciseIncludingClosedChapters } from "../config/userdata"
import { pointsText } from "./points"
import { tooltipOf } from "./tooltip"

/** What the exercise status bar item reads. */
export interface ExerciseStatusSources {
  workspaceManager: Pick<
    WorkspaceManager,
    "activeExercise" | "getExerciseContaining" | "onDidChangeExercises"
  >
  userData: Pick<
    UserData,
    "getExercise" | "getExerciseInClosedChapter" | "getCourse" | "onDidChangeCourses"
  >
}

/**
 * The status bar item that names the exercise the active editor belongs to, with its points,
 * and shows the exercise in the TestMyCode sidebar when clicked. Hidden on any other file. A test
 * run or submission in progress shows in `BackgroundStatusBarItem` instead.
 */
export class ExerciseStatusBarItem implements vscode.Disposable {
  private readonly _item: vscode.StatusBarItem
  private readonly _subscriptions: vscode.Disposable[]
  private _lastShown: WorkspaceExercise | undefined

  public constructor(private readonly _sources: ExerciseStatusSources) {
    this._item = vscode.window.createStatusBarItem(
      "tmc.activeExercise",
      vscode.StatusBarAlignment.Right,
      100,
    )
    this._item.name = "TestMyCode Exercise"
    const render = (): void => this.render()
    this._subscriptions = [
      vscode.window.onDidChangeActiveTextEditor(render),
      vscode.window.onDidChangeVisibleTextEditors(render),
      _sources.workspaceManager.onDidChangeExercises(render),
      _sources.userData.onDidChangeCourses(render),
    ]
    this.render()
  }

  /** Shows the item for the active editor's exercise, or hides it. */
  public render(): void {
    const exercise = this._shownExercise()
    if (!exercise) {
      this._item.hide()
      return
    }
    this._item.command = {
      title: "Show Exercise in Sidebar",
      command: "tmc.revealExerciseInSidebar",
      arguments: [exercise.uri],
    }
    const slug = displayNameOf(exercise)
    const storedResult = getExerciseIncludingClosedChapters(this._sources.userData, exercise.id)
    const stored = storedResult.ok ? storedResult.val.exercise : undefined
    const arePointsHeld =
      stored?.kind === "mooc" &&
      arePointsHeldForReview(stored.data.pendingReview, stored.data.awardedPoints)
    const points =
      stored && !arePointsHeld
        ? pointsText(stored.data.awardedPoints, stored.data.availablePoints)
        : undefined
    const course = this._sources.userData.getCourse(exercise.courseId)
    const standing = standingOf(stored, course.ok ? course.val : undefined)
    const shownStanding = standing?.text === "passed" ? undefined : standing

    this._item.text = [
      `$(beaker) ${slug}`,
      points?.short,
      shownStanding &&
        (shownStanding.icon
          ? `$(${shownStanding.icon}) ${shownStanding.text}`
          : shownStanding.text),
    ]
      .filter(Boolean)
      .join(", ")
    this._item.accessibilityInformation = {
      label:
        `TestMyCode exercise ${slug}` +
        (points ? `, ${points.spoken}` : "") +
        (shownStanding ? `, ${shownStanding.text}` : "") +
        ". Show in the TestMyCode sidebar",
    }
    this._item.tooltip = tooltipOf([
      slug,
      exercise.courseSlug,
      ...(points ? [`${points.short} points${standing ? `, ${standing.text}` : ""}`] : []),
      "Click to show it in the TestMyCode sidebar.",
    ])
    this._item.show()
  }

  public dispose(): void {
    vscode.Disposable.from(...this._subscriptions).dispose()
    this._item.dispose()
  }

  /**
   * The active editor's exercise; while a panel such as the submission result has the focus,
   * which leaves no active text editor, the one last shown if its editor is still visible.
   */
  private _shownExercise(): WorkspaceExercise | undefined {
    const { workspaceManager } = this._sources
    const active = workspaceManager.activeExercise
    const last = this._lastShown
    this._lastShown = active
    if (active || vscode.window.activeTextEditor || !last) {
      return active
    }
    const isStillVisible = vscode.window.visibleTextEditors.some((editor) => {
      const visible = workspaceManager.getExerciseContaining(editor.document.uri)
      return (
        visible !== undefined &&
        ExerciseIdentifier.key(visible.id) === ExerciseIdentifier.key(last.id)
      )
    })
    this._lastShown = isStillVisible ? last : undefined
    return this._lastShown
  }
}

/** Where an exercise stands in a few words, with the icon of the reason it is locked, if any. */
interface Standing {
  text: string
  icon?: string
}

function refusalStanding(refusal: SubmitRefusal, stored: Readonly<LocalCourseExercise>): Standing {
  return {
    text: submitRefusalLabel(refusal, chapterOf(stored)),
    icon: submitRefusalIcon(refusal, chapterOf(stored)),
  }
}

function chapterOf(stored: Readonly<LocalCourseExercise>): MoocExerciseChapter | undefined {
  return stored.kind === "mooc" ? stored.data.chapter : undefined
}

/**
 * Where the stored exercise stands, e.g. "passed", "1 try left" or "deadline passed"; `undefined`
 * when there is nothing to tell.
 */
function standingOf(
  stored: Readonly<LocalCourseExercise> | undefined,
  course: Readonly<LocalCourseData> | undefined,
): Standing | undefined {
  if (!stored) {
    return undefined
  }
  if (stored.data.passed) {
    return { text: "passed" }
  }
  if (stored.kind === "mooc" && stored.data.pendingReview !== undefined) {
    return {
      text: PENDING_REVIEW_LABELS[stored.data.pendingReview],
      icon: PENDING_REVIEW_ICONS[stored.data.pendingReview],
    }
  }
  const refusal = submitRefusalOf(stored, new Date(), course)
  if (refusal) {
    return refusalStanding(refusal, stored)
  }
  const tries = stored.kind === "mooc" ? triesLeftText(stored.data.triesLeft) : undefined
  return tries === undefined ? undefined : { text: tries }
}
