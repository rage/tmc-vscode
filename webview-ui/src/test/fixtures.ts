// Shared fixtures for the webview component tests. They satisfy the zod schemas in
// `shared/protocol`, so messages survive the `safeParse` gates on both sides.

import type {
  ExerciseTaskSubmissionStatus,
  SubmissionFinished,
  TestCase,
} from "../../../shared/langsSchema"
import type {
  ErrorHelpPanel,
  ExtensionToWebview,
  HelpTopic,
  SubmissionView,
} from "../../../shared/lib"

export function testCase(overrides: Partial<TestCase> = {}): TestCase {
  return {
    name: "test_case",
    successful: true,
    message: "",
    detailed_message: null,
    exception: [],
    ...overrides,
  }
}

export function errorHelpPanel(topic: HelpTopic): ErrorHelpPanel {
  return { id: 4, type: "ErrorHelp", topic }
}

export function startupHelpPanel(
  failures: Extract<HelpTopic, { kind: "startup" }>["failures"] = [],
): ErrorHelpPanel {
  return errorHelpPanel({ kind: "startup", failures })
}

/** A TMC server's graded submission of `part01-01_hello`, all tests passed. */
export function submissionFinished(
  overrides: Partial<SubmissionFinished> = {},
): SubmissionFinished {
  return {
    api_version: 7,
    all_tests_passed: true,
    user_id: 1,
    login: "student",
    course: "python-course",
    exercise_name: "part01-01_hello",
    status: "ok",
    points: ["1.1"],
    valgrind: null,
    submission_url: "https://tmc.mooc.fi/submissions/1",
    solution_url: null,
    submitted_at: "2026-09-29T00:00:00Z",
    processing_time: 1,
    reviewed: false,
    requests_review: false,
    paste_url: null,
    message_for_paste: null,
    missing_review_points: [],
    test_cases: [],
    feedback_questions: null,
    feedback_answer_url: null,
    error: null,
    validations: null,
    ...overrides,
  }
}

type MoocGrading = Extract<ExerciseTaskSubmissionStatus, { status: "grading" }>["grading"]

/** A courses.mooc.fi grading, fully graded with no score unless `overrides` say otherwise. */
export function moocGrading(overrides: Partial<MoocGrading> = {}): ExerciseTaskSubmissionStatus {
  return {
    status: "grading",
    grading: {
      grading_progress: "FullyGraded",
      score_given: null,
      grading_started_at: null,
      grading_completed_at: null,
      feedback_text: null,
      exercise_progress: null,
      test_results: null,
      submission_page_url: null,
      ...overrides,
    },
  }
}

export function submissionViewMessage(panelId: number, view: SubmissionView): ExtensionToWebview {
  return { type: "submissionView", target: { type: "ExerciseSubmission", id: panelId }, view }
}
