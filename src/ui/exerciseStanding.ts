import { upperFirst } from "lodash"

import type {
  CourseIdentifier,
  ExerciseIdentifier,
  SidebarExerciseStatus,
  SubmissionView,
} from "../../shared/lib"
import {
  arePointsHeldForReview,
  LocalCourseData,
  LocalCourseExercise,
  PENDING_REVIEW_LABELS,
  pendingReviewSentence,
  submitRefusalLabel,
  submitRefusalSentence,
  unwrap,
} from "../../shared/lib"
import type { UserData } from "../config/userdata"
import { getExerciseIncludingClosedChapters } from "../config/userdata"
import { standingView } from "../panels/submissionView"
import type { ExerciseView } from "./courseViewModel"
import { nextExerciseAfter } from "./courseViewModel"
import { modelSolutionUrl } from "./modelSolution"
import { submissionViews } from "./submissionViews"

/**
 * Whether a results screen leads on from `exercise` to the next one: it is passed, or all that
 * is left is a teacher's review, as the sidebar then continues past it too.
 */
export function leadsOnFrom(exercise: LocalCourseExercise): boolean {
  return (
    unwrap(exercise).passed ||
    (exercise.kind === "mooc" &&
      arePointsHeldForReview(exercise.data.pendingReview, exercise.data.awardedPoints))
  )
}

/**
 * The exercise to go on to after `exerciseId`, as a results panel offers it.
 *
 * @param now The instant deadlines are judged against.
 */
export function nextExerciseOf(
  userData: Pick<UserData, "getCourse" | "getExercise">,
  courseId: CourseIdentifier,
  exerciseId: ExerciseIdentifier,
  now = new Date(),
): SubmissionView["nextExercise"] {
  const course = userData.getCourse(courseId)
  const nextId = course.ok ? nextExerciseAfter(course.val, exerciseId, now) : undefined
  const next = nextId && userData.getExercise(nextId)
  return next?.ok && nextId
    ? { id: nextId, name: LocalCourseExercise.getDisplayName(next.val.course, next.val.exercise) }
    : undefined
}

/**
 * A results panel's view of `exerciseId` with no submission to show, as its stored course
 * stands now; `undefined` when the course no longer has it.
 */
export function exerciseStandingView(
  userData: Pick<UserData, "getCourse" | "getExercise" | "getExerciseInClosedChapter">,
  exerciseId: ExerciseIdentifier,
): SubmissionView | undefined {
  const stored = getExerciseIncludingClosedChapters(userData, exerciseId)
  if (stored.err) {
    return undefined
  }
  const view = standingView(stored.val.exercise, modelSolutionUrl(stored.val))
  const nextExercise = leadsOnFrom(stored.val.exercise)
    ? nextExerciseOf(userData, LocalCourseData.getCourseId(stored.val.course), exerciseId)
    : undefined
  return nextExercise ? { ...view, nextExercise } : view
}

/**
 * Where an exercise stands, and how its sidebar row, the block and its Explorer marker word it.
 * Built only by {@link standingOf}.
 */
export interface Standing {
  status: SidebarExerciseStatus
  /** The row's trailing word on the current row. */
  word: string | null
  /** The block's sentence. */
  sentence: string
}

function plain(status: SidebarExerciseStatus, word: string | null, sentence: string): Standing {
  return { status, word, sentence }
}

/** What the student's last local run or submission of the exercise shows, if anything. */
function latestViewOf(id: ExerciseIdentifier): SubmissionView | undefined {
  return submissionViews.latestFor(id)?.view
}

/**
 * The single source of an exercise's standing, for the sidebar's icon, row and block and for the
 * Explorer's folder marker.
 *
 * @param now The instant deadlines are judged against.
 */
export function standingOf(exercise: ExerciseView, now: Date): Standing {
  const points = `${exercise.awardedPoints} of ${exercise.availablePoints} points`
  const shortPoints = `${exercise.awardedPoints}/${exercise.availablePoints}`
  const latest = latestViewOf(exercise.id)
  switch (exercise.status) {
    case "downloading":
      return plain("downloading", "Downloading…", "Downloading the exercise…")
    case "downloadFailed":
      return plain("downloadFailed", "Download failed", "The exercise could not be downloaded.")
    case "removed":
      return plain("removed", "Removed", "This exercise was removed from the course.")
    case "browserOnly":
      return plain("browserOnly", "On the course page", "Do this exercise on the course page.")
    default:
      break
  }
  if (latest?.phase === "uploading") {
    return plain("grading", "Sending…", "Sending your submission…")
  }
  if (latest?.phase === "grading") {
    return plain("grading", "Grading…", "Submitted. Grading takes a moment.")
  }
  if (exercise.passed) {
    return plain("passed", `Passed ${shortPoints}`, `Passed, ${points}`)
  }
  if (exercise.pendingReview) {
    const label = PENDING_REVIEW_LABELS[exercise.pendingReview]
    return plain(
      "inReview",
      upperFirst(label),
      pendingReviewSentence(exercise.pendingReview, exercise.awardedPoints),
    )
  }
  if (exercise.isOutOfTries || exercise.submitRefusal === "outOfTries") {
    return plain("closed", "Out of tries", `Out of tries, ${points}`)
  }
  // A missed soft deadline still takes submissions, for fewer points, until the hard one.
  const { hardDeadline } = exercise
  if (
    exercise.submitRefusal === "deadlinePassed" ||
    exercise.status === "expired" ||
    (hardDeadline !== null && hardDeadline <= now)
  ) {
    return plain("closed", "Deadline passed", `Deadline passed, ${points}`)
  }
  if (exercise.submitRefusal) {
    const chapter = exercise.mooc?.chapter
    return plain(
      "closed",
      upperFirst(submitRefusalLabel(exercise.submitRefusal, chapter)),
      submitRefusalSentence(exercise.submitRefusal, exercise.name, chapter),
    )
  }
  if (latest?.phase === "testedLocally") {
    return {
      status: "testsPass",
      word: "Tests pass",
      sentence: "All tests pass on your computer",
    }
  }
  if (latest?.phase === "failedLocally") {
    const total = latest.testCases.length
    const passed = latest.testCases.filter((test) => test.successful).length
    return total > 0
      ? plain(
          "inProgress",
          `${passed} of ${total} tests`,
          `${passed} of ${total} tests pass on your computer`,
        )
      : plain("inProgress", "Tests failed", latest.headline)
  }
  if (exercise.awardedPoints > 0) {
    return plain("inProgress", shortPoints, `Submitted, ${points}`)
  }
  if (latest?.phase === "finished" && latest.tone === "failed") {
    return plain("inProgress", `Not passed ${shortPoints}`, `Not passed, ${points}`)
  }
  const isSubmitted =
    latest?.phase === "finished" ||
    latest?.phase === "failed" ||
    latest?.phase === "timedOut" ||
    latest?.phase === "manualReview"
  if (isSubmitted) {
    return plain("inProgress", "Submitted", latest.headline)
  }
  return plain("notStarted", null, "Not started yet")
}
