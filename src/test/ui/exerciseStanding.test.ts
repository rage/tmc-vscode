import { afterEach, describe, expect, test } from "vitest"

import { ExerciseStatus } from "../../api/workspaceManager"
import { failedLocallyView, testedLocallyView } from "../../panels/submissionView"
import type { ExerciseView } from "../../ui/courseViewModel"
import { removedFromCourse } from "../../ui/courseViewModel"
import { standingOf } from "../../ui/exerciseStanding"
import { submissionViews } from "../../ui/submissionViews"
import { idOfMoocExercise } from "../fixtures/identifiers"

const NOW = new Date("2026-06-01T12:00:00Z")
const ID = idOfMoocExercise("a")

function view(overrides: Partial<ExerciseView> = {}): ExerciseView {
  return {
    ...removedFromCourse({
      id: ID,
      courseId: { kind: "mooc", data: { moocCourseId: "c" } },
      backend: "mooc",
      courseSlug: "c",
      exerciseSlug: "a",
      status: ExerciseStatus.Open,
      uri: undefined as never,
    }),
    status: "opened",
    availablePoints: 2,
    ...overrides,
  }
}

function showTestRun(run: ReturnType<typeof testedLocallyView>): void {
  submissionViews.update({
    panel: {
      id: 1,
      type: "ExerciseSubmission",
      exerciseId: ID,
      backend: "mooc",
      exerciseName: "a",
      courseTitle: "c",
    },
    view: run,
    shouldReopen: false,
  })
}

describe("standingOf", function () {
  afterEach(function () {
    submissionViews.clear()
  })

  test("an exercise nothing has happened to is not started", function () {
    expect(standingOf(view(), NOW)).toMatchObject({ status: "notStarted", word: null })
  })

  test("passing every local test, unsubmitted, is its own standing", function () {
    showTestRun(testedLocallyView(1))
    expect(standingOf(view(), NOW)).toMatchObject({
      status: "testsPass",
      word: "Tests pass",
    })
  })

  test("partial points, failing tests and a failed run each stay in progress", function () {
    expect(standingOf(view({ awardedPoints: 1 }), NOW)).toMatchObject({
      status: "inProgress",
      word: "1/2",
    })
    showTestRun({ ...testedLocallyView(1), phase: "failedLocally", testCases: [] })
    expect(standingOf(view(), NOW).status).toBe("inProgress")
  })

  test("a submitted exercise that is passed wins over a local run", function () {
    showTestRun(testedLocallyView(1))
    expect(standingOf(view({ passed: true, awardedPoints: 2 }), NOW)).toMatchObject({
      status: "passed",
      word: "Passed 2/2",
    })
  })

  test("a refused submission closes the exercise and says why", function () {
    expect(standingOf(view({ submitRefusal: "chapterNotOpenYet" }), NOW).status).toBe("closed")
    expect(standingOf(view({ isOutOfTries: true }), NOW)).toMatchObject({
      status: "closed",
      word: "Out of tries",
    })
    expect(standingOf(view({ hardDeadline: new Date("2026-05-01T00:00:00Z") }), NOW)).toMatchObject(
      { status: "closed", word: "Deadline passed" },
    )
  })

  test("downloading, failed downloads, browser and removed exercises keep their own", function () {
    expect(standingOf(view({ status: "downloading" }), NOW).status).toBe("downloading")
    expect(standingOf(view({ status: "downloadFailed" }), NOW).status).toBe("downloadFailed")
    expect(standingOf(view({ status: "browserOnly" }), NOW).status).toBe("browserOnly")
    expect(standingOf(view({ status: "removed" }), NOW).status).toBe("removed")
  })

  test("a submission is sending until the backend has it, then grading", function () {
    showTestRun({ ...testedLocallyView(1), phase: "uploading" })
    expect(standingOf(view(), NOW)).toMatchObject({ status: "grading", word: "Sending…" })
    showTestRun({ ...testedLocallyView(1), phase: "grading" })
    expect(standingOf(view(), NOW)).toMatchObject({ status: "grading", word: "Grading…" })
  })

  test("a graded submission that did not pass says so with its points", function () {
    showTestRun({
      ...testedLocallyView(1),
      phase: "finished",
      tone: "failed",
      headline: "Not passed",
    })
    expect(standingOf(view(), NOW)).toMatchObject({
      status: "inProgress",
      word: "Not passed 0/2",
      sentence: "Not passed, 0 of 2 points",
    })
  })

  test("a failed local run counts its tests", function () {
    const failed = failedLocallyView(
      {
        runResult: {
          status: "TESTS_FAILED",
          testResults: [
            { name: "t1", successful: true, points: [], message: "", exception: [] },
            { name: "t2", successful: false, points: [], message: "", exception: [] },
          ],
          logs: {},
        } as never,
        styleValidation: null,
      },
      1,
    )
    showTestRun(failed)
    expect(standingOf(view(), NOW)).toMatchObject({ status: "inProgress", word: "1 of 2 tests" })
  })
})
