import { Err, Ok } from "ts-results"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import * as vscode from "vscode"

import type { SharedTmcCourseExercise, SidebarExerciseStatus } from "../../../shared/lib"
import { makeTmcKind } from "../../../shared/lib"
import type WorkspaceManager from "../../api/workspaceManager"
import type { UserData } from "../../config/userdata"
import ExerciseDecorationProvider, { decorationOf } from "../../ui/exerciseDecorationProvider"
import type { Standing } from "../../ui/exerciseStanding"
import { tmcCourseExercise, tmcLocalCourse } from "../fixtures/courses"
import { exerciseHelloWorld } from "../fixtures/workspaceManager"

function standing(status: SidebarExerciseStatus, sentence = "sentence"): Standing {
  return { status, word: null, sentence, isTestedLocally: false }
}

describe("decorationOf", function () {
  test("gives every standing a one-character badge of its own", function () {
    const statuses: SidebarExerciseStatus[] = [
      "notStarted",
      "inProgress",
      "testsPass",
      "grading",
      "passed",
      "closed",
      "inReview",
      "downloading",
      "downloadFailed",
      "browserOnly",
      "removed",
    ]
    const badges = statuses.map((status) => decorationOf(standing(status)).badge)
    expect(new Set(badges).size).toBe(statuses.length)
    expect(badges.every((badge) => badge?.length === 1)).toBe(true)
  })

  test("marks a not-started exercise with a neutral ring", function () {
    const decoration = decorationOf(standing("notStarted", "Not started yet"))
    expect(decoration).toMatchObject({ badge: "○", tooltip: "Not started yet" })
    expect(decoration.color).toEqual(new vscode.ThemeColor("descriptionForeground"))
  })

  test("tells tests passing apart from partial points and from passed", function () {
    const [testsPass, inProgress, passed] = (["testsPass", "inProgress", "passed"] as const).map(
      (status) => decorationOf(standing(status)).badge,
    )
    expect(new Set([testsPass, inProgress, passed]).size).toBe(3)
  })

  test("words the tooltip as the sidebar does", function () {
    expect(decorationOf(standing("passed", "Passed, 1 of 1 points")).tooltip).toBe(
      "Passed, 1 of 1 points",
    )
  })
})

const decorate = (provider: ExerciseDecorationProvider) =>
  provider.provideFileDecoration(exerciseHelloWorld.uri) as vscode.FileDecoration | undefined

describe("ExerciseDecorationProvider", function () {
  let exercise: SharedTmcCourseExercise | undefined
  let userData: UserData
  const workspaceManager = {
    getExerciseByPath: vi.fn(),
  } as unknown as WorkspaceManager

  beforeEach(function () {
    exercise = tmcCourseExercise({ id: 1 })
    userData = {
      getExercise: vi.fn(() =>
        exercise
          ? Ok({
              course: tmcLocalCourse({ exercises: [exercise] }),
              exercise: makeTmcKind(exercise),
            })
          : Err(new Error("none")),
      ),
      getExerciseInClosedChapter: vi.fn(() => Err(new Error("none"))),
    } as unknown as UserData
    vi.mocked(workspaceManager.getExerciseByPath).mockReturnValue(exerciseHelloWorld)
  })

  afterEach(function () {
    vi.useRealTimers()
  })

  test("marks an exercise folder nothing was done in as not started", function () {
    expect(decorate(new ExerciseDecorationProvider(userData, workspaceManager))).toMatchObject({
      badge: "○",
      tooltip: "Not started yet",
    })
  })

  test("marks a passed exercise", function () {
    exercise = tmcCourseExercise({ id: 1, passed: true, awardedPoints: 1 })
    expect(decorate(new ExerciseDecorationProvider(userData, workspaceManager))?.badge).toBe("⬤")
  })

  test("marks an exercise with some points as in progress", function () {
    exercise = tmcCourseExercise({ id: 1, availablePoints: 2, awardedPoints: 1 })
    expect(decorate(new ExerciseDecorationProvider(userData, workspaceManager))?.badge).toBe("◐")
  })

  test("marks an exercise past its deadline as closed", function () {
    exercise = tmcCourseExercise({ id: 1, deadline: "1970-01-01" })
    expect(decorate(new ExerciseDecorationProvider(userData, workspaceManager))).toMatchObject({
      badge: "⊘",
      tooltip: expect.stringContaining("Deadline passed"),
    })
  })

  test("marks an exercise its course no longer lists as removed", function () {
    exercise = undefined
    expect(decorate(new ExerciseDecorationProvider(userData, workspaceManager))?.badge).toBe("ⓘ")
  })

  test("leaves paths that are no exercise folder alone", function () {
    vi.mocked(workspaceManager.getExerciseByPath).mockReturnValue(undefined)
    const provider = new ExerciseDecorationProvider(userData, workspaceManager)
    expect(provider.provideFileDecoration(vscode.Uri.file("something.txt"))).toBeUndefined()
    expect(userData.getExercise).not.toHaveBeenCalled()
  })

  test("refreshes every marker once when any trigger fires, in a burst", function () {
    vi.useFakeTimers()
    const listeners: (() => void)[] = []
    const provider = new ExerciseDecorationProvider(userData, workspaceManager, [
      (refresh) => listeners.push(refresh),
      (refresh) => listeners.push(refresh),
    ])
    const changed = vi.fn()
    provider.onDidChangeFileDecorations(changed)

    listeners[0]?.()
    listeners[1]?.()
    listeners[0]?.()
    expect(changed).not.toHaveBeenCalled()
    vi.runAllTimers()

    expect(changed).toHaveBeenCalledTimes(1)
    expect(changed).toHaveBeenCalledWith(undefined)
  })

  test("stops a pending refresh on dispose", function () {
    vi.useFakeTimers()
    const provider = new ExerciseDecorationProvider(userData, workspaceManager)
    const changed = vi.fn()
    provider.onDidChangeFileDecorations(changed)
    provider.refreshAll()
    provider.dispose()
    vi.runAllTimers()
    expect(changed).not.toHaveBeenCalled()
  })
})
