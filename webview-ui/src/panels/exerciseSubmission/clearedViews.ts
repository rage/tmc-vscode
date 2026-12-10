import type { SubmissionView } from "../../../../shared/lib"

/** What a view keeps once its results are cleared: where the exercise stands, not what ran. */
function standingOf(previous: SubmissionView) {
  return {
    progressSteps: [],
    testCases: [],
    canKeepWaiting: false,
    canPaste: false,
    isLoggedOut: previous.isLoggedOut,
    exerciseState: previous.exerciseState,
    submitRefusal: previous.submitRefusal,
  } satisfies Partial<SubmissionView>
}

/** The view while a test run replaces `previous`'s results. */
export function runningTestsView(previous: SubmissionView): SubmissionView {
  return {
    ...standingOf(previous),
    phase: "standing",
    headline: "Running tests…",
    tone: "progress",
  }
}

/** The view of a run that ended without results, which `previous`'s must not stand in for. */
export function testsNotFinishedView(previous: SubmissionView): SubmissionView {
  return {
    ...standingOf(previous),
    phase: "standing",
    headline: "No test results",
    tone: "info",
    explanation: "The tests did not run to the end. Run them again to see the results.",
  }
}
