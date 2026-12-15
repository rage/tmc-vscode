import { createHmac, randomBytes, randomUUID, timingSafeEqual } from "crypto"
import fs from "fs"
import path from "path"

import type { Express, NextFunction, Request, Response } from "express"
import express from "express"
import multer from "multer"
import type { Context, Document } from "openapi-backend"
import { OpenAPIBackend } from "openapi-backend"

import {
  ANSWER_PROOF_HEADER,
  createChallenge,
  openProof,
  type AnswerTerms,
  type OpenedProof,
} from "./answerProof"
import { API_ERRORS, type ApiErrorMessageKey } from "./apiErrors"
import { buildTarZst } from "./archive"
import {
  createMoocFixtures,
  DEFAULT_MOOC_MOCK_BASE_URL,
  MOCK_DEFAULT_USER_ID,
  MOCK_USER_EMAIL,
  MOCK_USER_NAME,
  type ChapterLock,
  type Course,
  type CourseWithExercises,
  type ExerciseSlide,
  type GradingOutcome,
  type MoocExamFixture,
  type ExerciseTask,
  type MoocExerciseFixture,
  type MoocFixtures,
} from "./fixtures"
import {
  createMoocOAuthState,
  EXERCISE_SERVICES_SCOPE,
  expireMoocAccessToken,
  type MoocOAuthState,
  registerMoocOAuthRoutes,
  scopesForBearer,
  setDeviceFlowClock,
} from "./oauth"

// Spec-validated mock of the courses.mooc.fi exercise-services client API
// (`/api/v0/exercise-services/client`).
//
// openapi-backend routes by operationId and validates every request and, via
// postResponseHandler, every response against the vendored spec
// (`pnpm run vendor:langs-openapi`); a drifting response becomes a loud 500.
// The spec covers success bodies only (ApiErrorResponse constrains no member),
// so error envelopes are pinned against ./apiErrors.
//
// Auth: every resource endpoint requires a bearer by default and answers with
// sp331's raw 401/403 envelope, exercising the refresh-retry/delete seam.
// `requireAuth: false` opts out (e.g. localhost, to which the CLI sends no bearer
// unless TMC_LANGS_MOOC_TRUST_LOCALHOST is set).

const SPEC_PATH = path.join(__dirname, "exercise-services-client.openapi.generated.json")

// All mutable state is per mock (built by registerMoocRoutes): suites run several
// mocks in one process and they must share nothing.

// Two submission id spaces, as in the real backend: `/grading` is polled with the
// exercise-task-submission id; the list, `/download` and `/share` use the
// exercise-slide-submission id. Submit returns both and the record is indexed under both.

/** Binary, since the mock authenticates one student; another student's submissions are seeded. */
type SubmissionOwner = "caller" | "another-user"

/**
 * A graded submission, or an ungraded snapshot (`pastes`, `backups`): no task-submission id,
 * no try used, no points, visible only to the list and `/download`; `/share` takes graded ones only.
 */
type SubmissionKind = "submission" | "paste" | "backup"

interface SubmissionRecord {
  kind: SubmissionKind
  exerciseId: string
  /** Returned by submit; the id `/grading` is polled with. Unused for a snapshot. */
  taskSubmissionId: string
  /** The id the submissions list, `/download` and `/share` use; a snapshot's own id. */
  slideSubmissionId: string
  owner: SubmissionOwner
  polls: number
  createdAt: string
  /** Host file ids the submit named, in request order; what `/download` returns. */
  fileIds: string[]
  /** `/share` has minted a link to it. */
  isShared: boolean
}

// `POST exercises/{id}/files` uploads are bound to (exercise, user) and soft-deleted when
// reaped, as in the host.

interface UploadRecord {
  /**
   * The host's file id, the ONLY id a submit may name. Not the client-chosen multipart field
   * name, so a client confusing the two fails as in production.
   */
  id: string
  name: string
  /** Echoed from the part's Content-Type, as the host does; not inferred from the name. */
  mime: string
  sizeBytes: number
  /** Path segment under the spec-exempt file-store route, as the real host mints. */
  storedName: string
  /** A submit naming this file for any other exercise gets `unknown_upload`. */
  exerciseId: string
  /** Soft-deleted (reaped): a submit naming it gets `upload_expired`, not `unknown_upload`. */
  expired: boolean
  /** The challenge it was uploaded under; only the answer spending that one may name it until then. */
  proof?: { signature: string; expiresAtMs: number }
}

/** What the next `answer-challenge` reports, set by {@link MoocMockControls.armNextAnswerChallenge}. */
export interface ArmedAnswerChallenge {
  slowdown?: "none" | "mild" | "strong"
  reason?: "user" | "surge"
  /** Seconds the challenge lives; 0 is one the client cannot finish in time. */
  expiresInSeconds?: number
  /** Key derivations the solve takes, drawn within half to one and a half times this. */
  work?: number
}

/** Issued and spent answer challenges, as {@link MoocMockControls.answerProofState} reports. */
export interface AnswerProofState {
  issued: number
  spent: number
}

interface MoocMockState {
  /** Absolute origin every URL this mock hands out is built from. */
  baseUrl: string
  fixtures: MoocFixtures
  /** Slide and task lookups by their OWN ids, for submit's slide/task ownership checks. */
  slideById: Map<string, ExerciseSlide>
  slideIdByTaskId: Map<string, string>
  /** The course an exercise belongs to, which is where its enrollment is recorded. */
  courseByExerciseId: Map<string, CourseWithExercises>
  /**
   * Deliberately uneven so progress aggregation sees differing weights; passingExercise
   * stays 1 for the single-exercise pythonCourse progress assertion.
   */
  scoreMaximumByExerciseId: Map<string, number>
  submissionsByTaskId: Map<string, SubmissionRecord>
  /** Submissions and snapshots, by the id the list reports. */
  submissionsBySlideId: Map<string, SubmissionRecord>
  /** Submissions and snapshots, oldest first. */
  submissionsByExercise: Map<string, SubmissionRecord[]>
  /** When each paste of an exercise was stored, for the paste rate limit. */
  pasteTimesByExercise: Map<string, number[]>
  /** When each share link was minted, for the share rate limit. */
  shareTimes: number[]
  /** Exercises a teacher has deleted since the student downloaded them. */
  removedExerciseIds: Set<string>
  /** Courses a teacher has closed to students or deleted; the rest are open. */
  courseAccessById: Map<string, Exclude<MockCourseAccess, "open">>
  /** The chapter a teacher has put an exercise in; fixtures are in none. */
  chapterByExerciseId: Map<string, MockChapter>
  /** Numbers a test set over the ones counted from the material; `null` is an exercise with none. */
  exerciseNumberOverrides: Map<string, number | null>
  /** Where chapter locking's teacher review has an exercise; fixtures have none. */
  reviewByExerciseId: Map<string, MockReview>
  /** What a course's review process reports for an exercise; fixtures have none. */
  reviewProgressByExerciseId: Map<string, MockReviewProgress>
  /** Exams whose time is up: not served, and their gradings are no longer hidden. */
  endedExamIds: Set<string>
  /** Outcomes a test set over the fixtures'; see {@link MoocMockControls.setGradingOutcome}. */
  gradingOutcomeOverrides: Map<string, GradingOutcome>
  /** Every request outside the control routes gets its connection destroyed. */
  areConnectionsDropped: boolean
  /** Courses whose settings reveal model solutions to every student. */
  modelSolutionRevealedCourseIds: Set<string>
  uploadsById: Map<string, UploadRecord>
  /** Uploaded bytes keyed by stored path segment, served by the file-store route. */
  uploadBytesByStoredName: Map<string, Buffer>
  /** One-shot: the next upload batch is stored already reaped. */
  expireNextUpload: boolean
  /** Signs the answer challenges; they verify only against the mock that issued them. */
  answerProofSecret: string
  /** Signatures of the challenges a stored answer has used, with their expiry. */
  spentAnswerProofs: Map<string, number>
  issuedAnswerProofCount: number
  /** One-shot: the next challenge issued looks like this. */
  armedAnswerChallenge: ArmedAnswerChallenge | undefined
  /** One-shot: the next answer with a valid proof is refused as stale, spending the proof. */
  isNextAnswerProofStale: boolean
  /** One-shot per entry: the next call to this operationId answers with this status. */
  failNextByOperation: Map<string, number>
  /** One-shot: the next exercise archive download fails, this late. */
  failNextArchive: { delayMs: number } | undefined
  /** One-shot: the next exercise archive download succeeds, this many ms late. */
  delayNextArchiveMs: number | undefined
  /** Exercises republished with a new template, by id, with each task's checksum before it. */
  checksumsBeforeUpdate: Map<string, string[]>
  // Last authenticated request's `Authorization` header and a count, surfaced via
  // `GET /mooc-mock/auth-state`: the mock runs in a separate process from the test.
  lastAuthorization: string | undefined
  /** The `X-Client-Version` of the last authenticated request, if it sent one. */
  lastClientVersion: string | undefined
  authenticatedRequestCount: number
  /** This instance's isolated device-flow + issued-token state; see oauth.ts. */
  oauth: MoocOAuthState
  /** The account every token acts for, as `GET me` reports it. */
  currentUserId: string
}

/** The half of a mock's state that is derived from its base URL. */
type FixtureIndex = Pick<
  MoocMockState,
  | "baseUrl"
  | "fixtures"
  | "slideById"
  | "slideIdByTaskId"
  | "courseByExerciseId"
  | "scoreMaximumByExerciseId"
>

const indexFixtures = (baseUrl: string): FixtureIndex => {
  const fixtures = createMoocFixtures(baseUrl)
  const slideById = new Map<string, ExerciseSlide>()
  const slideIdByTaskId = new Map<string, string>()
  const courseByExerciseId = new Map<string, CourseWithExercises>()
  for (const exercise of fixtures.exerciseById.values()) {
    slideById.set(exercise.slide.slide_id, exercise.slide)
    for (const task of exercise.slide.tasks) {
      slideIdByTaskId.set(task.task_id, exercise.slide.slide_id)
    }
  }
  for (const course of fixtures.courses) {
    for (const exercise of course.exercises) {
      courseByExerciseId.set(exercise.slide.exercise_id, course)
    }
  }
  return {
    baseUrl,
    fixtures,
    slideById,
    slideIdByTaskId,
    courseByExerciseId,
    scoreMaximumByExerciseId: new Map([
      [fixtures.passingExercise.slide.exercise_id, 1],
      [fixtures.failingExercise.slide.exercise_id, 2],
      [fixtures.pendingManualExercise.slide.exercise_id, 3],
    ]),
  }
}

const createMoocMockState = (baseUrl: string): MoocMockState => ({
  ...indexFixtures(baseUrl),
  submissionsByTaskId: new Map(),
  submissionsBySlideId: new Map(),
  submissionsByExercise: new Map(),
  pasteTimesByExercise: new Map(),
  shareTimes: [],
  removedExerciseIds: new Set(),
  courseAccessById: new Map(),
  reviewByExerciseId: new Map(),
  reviewProgressByExerciseId: new Map(),
  endedExamIds: new Set(),
  gradingOutcomeOverrides: new Map(),
  areConnectionsDropped: false,
  modelSolutionRevealedCourseIds: new Set(),
  chapterByExerciseId: new Map(),
  exerciseNumberOverrides: new Map(),
  uploadsById: new Map(),
  uploadBytesByStoredName: new Map(),
  expireNextUpload: false,
  answerProofSecret: randomBytes(32).toString("hex"),
  spentAnswerProofs: new Map(),
  issuedAnswerProofCount: 0,
  armedAnswerChallenge: undefined,
  isNextAnswerProofStale: false,
  failNextByOperation: new Map(),
  failNextArchive: undefined,
  delayNextArchiveMs: undefined,
  checksumsBeforeUpdate: new Map(),
  lastAuthorization: undefined,
  lastClientVersion: undefined,
  authenticatedRequestCount: 0,
  oauth: createMoocOAuthState(),
  currentUserId: MOCK_DEFAULT_USER_ID,
})

/**
 * The host error each injectable {@link MoocMockControls.failNext} status stands for; a status
 * alone is ambiguous (several message keys share one). Other statuses cannot be injected.
 */
const FAULT_ERRORS: Record<number, ApiErrorMessageKey> = {
  401: "unauthorized",
  403: "forbidden",
  404: "not_found",
  422: "validation_error",
  426: "obsolete_client",
  429: "rate_limited",
  500: "internal_error",
}

/** Why {@link MoocMockControls.failNext} refused to arm a fault. */
type FailNextRejection = "unknown-operation" | "unsupported-status"

/** What the course material's review process reports of an exercise in `ExerciseProgress`. */
export interface MockReviewProgress {
  reviewing_stage?: ReviewingStage
  teacher_review?: {
    decision: string
    score_given: number
    created_at: string
    justification?: string | null
  }
}

export type ReviewingStage =
  | "peer_review"
  | "self_review"
  | "waiting_for_peer_reviews"
  | "waiting_for_teacher"
  | "reviewed_and_locked"
  | "locked"
  | "not_answered_and_locked"

/** The course fields a test may change; see {@link MoocMockControls.setCourseFields}. */
export type MockCourseFields = Pick<
  Course,
  "language_code" | "moved_to_course_id" | "closed_at" | "successor_course_id"
> & { is_staff?: boolean; exercise_numbering?: NonNullable<Course["exercise_numbering"]> }

/** Whether students may reach a course, see {@link MoocMockControls.setCourseAccess}. */
export type MockCourseAccess = "open" | "forbidden" | "deleted"

/**
 * Drives one mock's state from a test or a control route. Reach it with
 * {@link moocMockOf} on the app the mock was mounted on.
 */
export interface MoocMockControls {
  /**
   * Discards submissions, uploads, the auth observation, enrollment changes and OAuth
   * tokens; fixtures and base URL survive.
   */
  reset: () => void
  /** Soft-deletes an upload, as the host's reaper does; false for an unknown id. */
  expireUpload: (fileId: string) => boolean
  /**
   * Arms the reaper to consume the NEXT upload batch so the following submit sees
   * `upload_expired`; the race the CLI's upload retry exists for is otherwise unreachable.
   */
  expireNextUpload: () => void
  /**
   * Arms the next `answer-challenge` to report this `slowdown`, `reason` and lifetime, as the
   * host does under load; an `expiresInSeconds` of 0 is one a client reports as out of time.
   */
  armNextAnswerChallenge: (armed: ArmedAnswerChallenge) => void
  /**
   * Arms the next answer carrying a valid proof to be refused 409 `answer_proof_stale`, as when
   * the host's difficulty rose since the challenge was issued. The proof is spent, so a client
   * fetches a new one; {@link failNext} cannot reach this, as it would leave the proof unspent.
   */
  armNextStaleAnswerProof: () => void
  /** How many answer challenges the mock has issued and how many stored answers spent. */
  answerProofState: () => AnswerProofState
  /**
   * Arms a one-shot failure: the next call to `operationId` answers with the host error for
   * `status` without running its handler. Returns why it could not be armed, else undefined.
   */
  failNext: (operationId: string, status: number) => FailNextRejection | undefined
  /**
   * Arms a one-shot failure of the next exercise archive download, which answers 500 after
   * `delayMs`: the archive route is outside the client API, so {@link failNext} cannot reach it.
   */
  failNextArchive: (delayMs?: number) => void
  /** Arms a one-shot delay of the next exercise archive download, which then succeeds. */
  delayNextArchive: (delayMs: number) => void
  /**
   * Republishes an exercise with a new template, as a teacher can: its checksum changes, so a
   * client that downloaded it finds an update. Returns false for an unknown exercise.
   */
  publishExerciseUpdate: (exerciseId: string) => boolean
  /**
   * Seeds a submission with no files, so its download is an empty list; a submit through the
   * client API cannot produce one. Returns undefined for an unknown exercise.
   */
  seedFilelessSubmission: (
    exerciseId: string,
  ) => { taskSubmissionId: string; slideSubmissionId: string } | undefined
  /**
   * Seeds another student's submission, so grading and download answer 403 and share 404; no
   * client action produces one. Returns undefined for an unknown exercise.
   */
  seedForeignSubmission: (
    exerciseId: string,
  ) => { taskSubmissionId: string; slideSubmissionId: string } | undefined
  /** Stores a shared paste without spending paste or share quota; undefined for an unknown exercise. */
  seedPaste: (exerciseId: string) => { slideSubmissionId: string } | undefined
  /** Enrolls the student on a fixture course or withdraws them; false for an unknown course. */
  setEnrolled: (courseId: string, enrolled: boolean) => boolean
  /**
   * Closes a fixture course to students (`forbidden`, as a draft course is), deletes it
   * (`deleted`), or reopens it (`open`). Returns false for an unknown course.
   */
  setCourseAccess: (courseId: string, access: MockCourseAccess) => boolean
  /** Sets a fixture course's AI-use policy; false for an unknown course. */
  setAiPolicy: (courseId: string, policy: NonNullable<Course["ai_policy"]>) => boolean
  /**
   * Revokes every token this instance has minted or seeded, as revoking the grant on the
   * account page does: resource calls and refreshes fail until a new login or a reset.
   */
  revokeGrant: () => void
  /**
   * Deletes a fixture exercise from its course, or brings it back; every client operation
   * treats a deleted one as never existing. Returns false for an unknown exercise.
   */
  setExerciseRemoved: (exerciseId: string, removed: boolean) => boolean
  /** Puts a fixture exercise in a chapter, or in none with `undefined`; false for an unknown one. */
  setExerciseChapter: (exerciseId: string, chapter: MockChapter | undefined) => boolean
  /**
   * Gives an exercise `number` instead of its position in the material, which makes a gap; `null`
   * gives it none, `undefined` restores the counted one. False for an unknown exercise.
   */
  setExerciseNumber: (exerciseId: string, number: number | null | undefined) => boolean
  /** Puts a fixture exercise in chapter locking's teacher review, or out with `undefined`. */
  setExerciseReview: (exerciseId: string, review: MockReview | undefined) => boolean
  /** Sets what the review process reports for an exercise, or clears it; false for an unknown one. */
  setExerciseReviewProgress: (
    exerciseId: string,
    progress: MockReviewProgress | undefined,
  ) => boolean
  /**
   * Makes an exercise's submissions grade with `outcome` instead of its fixture's, or with
   * `undefined` restores that; false for an unknown exercise.
   */
  setGradingOutcome: (exerciseId: string, outcome: GradingOutcome | undefined) => boolean
  /**
   * Makes the whole mock, both backends included, drop every connection, as an unreachable
   * server does; the control routes still answer so a test can end it.
   */
  setConnectionsDropped: (dropped: boolean) => void
  /** Ends an exam's answering time, or restores it; false for an unknown exam. */
  setExamEnded: (examId: string, ended: boolean) => boolean
  /** Makes the course's settings reveal model solutions to everyone; false for an unknown course. */
  setModelSolutionRevealed: (courseId: string, revealed: boolean) => boolean
  /**
   * Changes what `GET courses` reports of a fixture course, and whether the student teaches it;
   * false for an unknown course.
   */
  setCourseFields: (courseId: string, fields: MockCourseFields) => boolean
  /** Makes every token act for another account, as when a second student logs in on one computer. */
  setCurrentUser: (userId: string) => void
  /** Points every URL this mock hands out at `baseUrl`. */
  rebase: (baseUrl: string) => void
  /**
   * Drives the device-flow clock so a test crosses a poll interval or token lifetime without
   * sleeping; no argument restores wall time.
   */
  setOAuthClock: (clock?: () => number) => void
  /** Scopes `token` carries while honoured, or undefined: what tmc-server learns from introspection. */
  introspect: (token: string) => string[] | undefined
}

/** Records a submission, or with `kind` a snapshot, under both id spaces and its exercise. */
const retainSubmission = (
  state: MoocMockState,
  exerciseId: string,
  fileIds: string[],
  owner: SubmissionOwner = "caller",
  kind: SubmissionKind = "submission",
): SubmissionRecord => {
  const record: SubmissionRecord = {
    kind,
    exerciseId,
    taskSubmissionId: randomUUID(),
    slideSubmissionId: randomUUID(),
    owner,
    polls: 0,
    createdAt: new Date().toISOString(),
    fileIds: [...fileIds],
    isShared: false,
  }
  if (kind === "submission") {
    state.submissionsByTaskId.set(record.taskSubmissionId, record)
  }
  state.submissionsBySlideId.set(record.slideSubmissionId, record)
  const list = state.submissionsByExercise.get(exerciseId) ?? []
  list.push(record)
  state.submissionsByExercise.set(exerciseId, list)
  return record
}

/** Backups the host keeps per student and exercise; storing one more drops the oldest. */
const MAX_BACKUPS_PER_EXERCISE = 20

const dropBackupsOverCap = (state: MoocMockState, exerciseId: string): void => {
  const list = state.submissionsByExercise.get(exerciseId) ?? []
  const backups = list.filter((record) => record.owner === "caller" && record.kind === "backup")
  const dropped = new Set(backups.slice(0, Math.max(0, backups.length - MAX_BACKUPS_PER_EXERCISE)))
  for (const record of dropped) {
    state.submissionsBySlideId.delete(record.slideSubmissionId)
  }
  state.submissionsByExercise.set(
    exerciseId,
    list.filter((record) => !dropped.has(record)),
  )
}

interface RateWindow {
  lengthMs: number
  max: number
}

const PASTE_LIMITS: RateWindow[] = [
  { lengthMs: 60 * 1000, max: 3 },
  { lengthMs: 60 * 60 * 1000, max: 20 },
]
/** Share links per student over all exercises, pastes included. */
const SHARE_LIMITS: RateWindow[] = [
  { lengthMs: 60 * 1000, max: 10 },
  { lengthMs: 60 * 60 * 1000, max: 60 },
]
/** Live pastes of one exercise a student may hold; never trimmed. */
const MAX_PASTES_PER_EXERCISE = 200

/**
 * Seconds until one more event fits every window, or undefined when it fits now. Prunes
 * `times` (oldest first) to the longest window.
 */
const retryAfterSeconds = (times: number[], windows: RateWindow[]): number | undefined => {
  const now = Date.now()
  const longest = Math.max(...windows.map((window) => window.lengthMs))
  times.splice(0, times.length, ...times.filter((at) => now - at < longest))
  const waits = windows.flatMap(({ lengthMs, max }) => {
    const blocking = times.filter((at) => now - at < lengthMs).at(-max)
    return blocking === undefined
      ? []
      : [Math.max(1, Math.ceil((blocking + lengthMs - now) / 1000))]
  })
  return waits.length > 0 ? Math.max(...waits) : undefined
}

/** Refuses a paste past the live-paste cap or the paste or share rate; otherwise counts it. */
const claimPasteQuota = (state: MoocMockState, exerciseId: string): MockResponse | undefined => {
  const livePastes = callerEntriesFor(state, exerciseId).filter((record) => record.kind === "paste")
  if (livePastes.length >= MAX_PASTES_PER_EXERCISE) {
    return apiError(
      "paste_limit_reached",
      "You have stored the maximum number of pastes of this exercise.",
    )
  }
  const times = state.pasteTimesByExercise.get(exerciseId) ?? []
  const retryAfter = retryAfterSeconds(times, PASTE_LIMITS)
  if (retryAfter !== undefined) {
    return rateLimited(
      "paste_rate_limited",
      "Too many pastes of this exercise; try again later.",
      retryAfter,
    )
  }
  const limited = claimShareLink(state)
  if (limited) {
    return limited
  }
  state.pasteTimesByExercise.set(exerciseId, [...times, Date.now()])
  return undefined
}

const rateLimited = (
  messageKey: "paste_rate_limited" | "share_rate_limited",
  message: string,
  retryAfter: number,
): MockResponse => ({
  ...apiError(messageKey, message),
  headers: { "Retry-After": String(retryAfter) },
})

/** Refuses a share link past the per-student rate; otherwise counts it. */
const claimShareLink = (state: MoocMockState): MockResponse | undefined => {
  const retryAfter = retryAfterSeconds(state.shareTimes, SHARE_LIMITS)
  if (retryAfter !== undefined) {
    return rateLimited(
      "share_rate_limited",
      "Too many share links created recently; try again later.",
      retryAfter,
    )
  }
  state.shareTimes.push(Date.now())
  return undefined
}

const createMoocMockControls = (
  state: MoocMockState,
  knownOperation: (operationId: string) => boolean,
): MoocMockControls => ({
  reset: () => {
    state.submissionsByTaskId.clear()
    state.submissionsBySlideId.clear()
    state.submissionsByExercise.clear()
    state.pasteTimesByExercise.clear()
    state.shareTimes.length = 0
    state.removedExerciseIds.clear()
    state.courseAccessById.clear()
    state.chapterByExerciseId.clear()
    state.exerciseNumberOverrides.clear()
    state.reviewByExerciseId.clear()
    state.reviewProgressByExerciseId.clear()
    state.endedExamIds.clear()
    state.gradingOutcomeOverrides.clear()
    state.areConnectionsDropped = false
    state.modelSolutionRevealedCourseIds.clear()
    state.uploadsById.clear()
    state.uploadBytesByStoredName.clear()
    state.expireNextUpload = false
    state.spentAnswerProofs.clear()
    state.issuedAnswerProofCount = 0
    state.armedAnswerChallenge = undefined
    state.isNextAnswerProofStale = false
    state.failNextByOperation.clear()
    state.failNextArchive = undefined
    state.delayNextArchiveMs = undefined
    for (const [exerciseId, checksums] of state.checksumsBeforeUpdate) {
      state.fixtures.exerciseById.get(exerciseId)?.slide.tasks.forEach((task, index) => {
        task.public_spec.checksum = checksums[index] ?? task.public_spec.checksum
      })
    }
    state.checksumsBeforeUpdate.clear()
    state.lastAuthorization = undefined
    state.lastClientVersion = undefined
    state.authenticatedRequestCount = 0
    state.oauth.reset()
    state.currentUserId = MOCK_DEFAULT_USER_ID
    const byDefault = new Map(
      createMoocFixtures(state.baseUrl).courses.map((c) => [c.course.id, c]),
    )
    for (const course of state.fixtures.courses) {
      const fixture = byDefault.get(course.course.id)
      course.enrolled = fixture?.enrolled ?? course.enrolled
      course.staff = fixture?.staff ?? course.staff
      course.course = fixture?.course ?? course.course
    }
  },
  expireUpload: (fileId) => {
    const upload = state.uploadsById.get(fileId)
    if (!upload) {
      return false
    }
    upload.expired = true
    state.uploadBytesByStoredName.delete(upload.storedName)
    return true
  },
  expireNextUpload: () => {
    state.expireNextUpload = true
  },
  armNextAnswerChallenge: (armed) => {
    state.armedAnswerChallenge = armed
  },
  armNextStaleAnswerProof: () => {
    state.isNextAnswerProofStale = true
  },
  answerProofState: () => ({
    issued: state.issuedAnswerProofCount,
    spent: state.spentAnswerProofs.size,
  }),
  failNext: (operationId, status) => {
    if (!knownOperation(operationId)) {
      return "unknown-operation"
    }
    if (!(status in FAULT_ERRORS)) {
      return "unsupported-status"
    }
    state.failNextByOperation.set(operationId, status)
    return undefined
  },
  failNextArchive: (delayMs = 0) => {
    state.failNextArchive = { delayMs }
  },
  delayNextArchive: (delayMs) => {
    state.delayNextArchiveMs = delayMs
  },
  publishExerciseUpdate: (exerciseId) => {
    const exercise = state.fixtures.exerciseById.get(exerciseId)
    if (!exercise) {
      return false
    }
    const { tasks } = exercise.slide
    if (!state.checksumsBeforeUpdate.has(exerciseId)) {
      state.checksumsBeforeUpdate.set(
        exerciseId,
        tasks.map((task) => task.public_spec.checksum),
      )
    }
    for (const task of tasks) {
      task.public_spec.checksum = `${task.public_spec.checksum}-updated`
    }
    return true
  },
  seedFilelessSubmission: (exerciseId) => {
    if (!state.fixtures.exerciseById.has(exerciseId)) {
      return undefined
    }
    const { taskSubmissionId, slideSubmissionId } = retainSubmission(state, exerciseId, [])
    return { taskSubmissionId, slideSubmissionId }
  },
  seedForeignSubmission: (exerciseId) => {
    if (!state.fixtures.exerciseById.has(exerciseId)) {
      return undefined
    }
    const { taskSubmissionId, slideSubmissionId } = retainSubmission(
      state,
      exerciseId,
      [],
      "another-user",
    )
    return { taskSubmissionId, slideSubmissionId }
  },
  seedPaste: (exerciseId) => {
    if (!state.fixtures.exerciseById.has(exerciseId)) {
      return undefined
    }
    const record = retainSubmission(state, exerciseId, [], "caller", "paste")
    record.isShared = true
    return { slideSubmissionId: record.slideSubmissionId }
  },
  setEnrolled: (courseId, enrolled) => {
    const course = state.fixtures.courses.find((c) => c.course.id === courseId)
    if (!course) {
      return false
    }
    course.enrolled = enrolled
    return true
  },
  setCourseAccess: (courseId, access) => {
    if (!findCourse(state, courseId) && !state.courseAccessById.has(courseId)) {
      return false
    }
    if (access === "open") {
      state.courseAccessById.delete(courseId)
    } else {
      state.courseAccessById.set(courseId, access)
    }
    return true
  },
  setAiPolicy: (courseId, policy) => {
    const course = state.fixtures.courses.find((c) => c.course.id === courseId)
    if (!course) {
      return false
    }
    // A copy: the fixture's course object is shared by every mock instance.
    course.course = { ...course.course, ai_policy: policy }
    return true
  },
  revokeGrant: () => {
    state.oauth.issuedAccessTokens.clear()
    state.oauth.issuedRefreshTokens.clear()
  },
  setCurrentUser: (userId) => {
    state.currentUserId = userId
  },
  setExerciseRemoved: (exerciseId, removed) => {
    if (!state.fixtures.exerciseById.has(exerciseId)) {
      return false
    }
    if (removed) {
      state.removedExerciseIds.add(exerciseId)
    } else {
      state.removedExerciseIds.delete(exerciseId)
    }
    return true
  },
  setExerciseNumber: (exerciseId, number) => {
    if (!state.fixtures.exerciseById.has(exerciseId)) {
      return false
    }
    if (number === undefined) {
      state.exerciseNumberOverrides.delete(exerciseId)
    } else {
      state.exerciseNumberOverrides.set(exerciseId, number)
    }
    return true
  },
  setExerciseChapter: (exerciseId, chapter) => {
    if (!state.fixtures.exerciseById.has(exerciseId)) {
      return false
    }
    if (chapter) {
      state.chapterByExerciseId.set(exerciseId, chapter)
    } else {
      state.chapterByExerciseId.delete(exerciseId)
    }
    return true
  },
  setExerciseReviewProgress: (exerciseId, progress) => {
    if (!state.fixtures.exerciseById.has(exerciseId)) {
      return false
    }
    if (progress) {
      state.reviewProgressByExerciseId.set(exerciseId, progress)
    } else {
      state.reviewProgressByExerciseId.delete(exerciseId)
    }
    return true
  },
  setGradingOutcome: (exerciseId, outcome) => {
    if (!state.fixtures.exerciseById.has(exerciseId)) {
      return false
    }
    if (outcome) {
      state.gradingOutcomeOverrides.set(exerciseId, outcome)
    } else {
      state.gradingOutcomeOverrides.delete(exerciseId)
    }
    return true
  },
  setConnectionsDropped: (dropped) => {
    state.areConnectionsDropped = dropped
  },
  setExamEnded: (examId, ended) => {
    if (!state.fixtures.exams.some((exam) => exam.id === examId)) {
      return false
    }
    if (ended) {
      state.endedExamIds.add(examId)
    } else {
      state.endedExamIds.delete(examId)
    }
    return true
  },
  setModelSolutionRevealed: (courseId, revealed) => {
    if (!state.fixtures.courses.some((c) => c.course.id === courseId)) {
      return false
    }
    if (revealed) {
      state.modelSolutionRevealedCourseIds.add(courseId)
    } else {
      state.modelSolutionRevealedCourseIds.delete(courseId)
    }
    return true
  },
  setCourseFields: (courseId, { is_staff: isStaff, ...fields }) => {
    const course = state.fixtures.courses.find((c) => c.course.id === courseId)
    if (!course) {
      return false
    }
    // A copy: the fixture's course object is shared by every mock instance.
    course.course = { ...course.course, ...fields }
    course.staff = isStaff ?? course.staff
    return true
  },
  setExerciseReview: (exerciseId, review) => {
    if (!state.fixtures.exerciseById.has(exerciseId)) {
      return false
    }
    if (review) {
      state.reviewByExerciseId.set(exerciseId, review)
    } else {
      state.reviewByExerciseId.delete(exerciseId)
    }
    return true
  },
  rebase: (baseUrl) => void Object.assign(state, indexFixtures(baseUrl)),
  setOAuthClock: (clock) => setDeviceFlowClock(state.oauth, clock),
  introspect: (token) => scopesForBearer(state.oauth, token),
})

interface MockResponse {
  status: number
  body: unknown
  headers?: Record<string, string>
}

const ok = (body: unknown): MockResponse => ({ status: 200, body })

/**
 * The host's `ApiErrorResponse` envelope for `messageKey`; like the host, omits an empty
 * `errors` array and an absent `metadata`.
 */
const apiErrorBody = (
  messageKey: ApiErrorMessageKey,
  message: string,
): Record<string, unknown> => ({
  type: API_ERRORS[messageKey].type,
  message_key: messageKey,
  message,
})

/**
 * A controlled error whose status comes from the key's variant, as on the host; a handler
 * picking its own status could disagree with the host while still satisfying the spec.
 */
const apiError = (messageKey: ApiErrorMessageKey, message: string): MockResponse => ({
  status: API_ERRORS[messageKey].status,
  body: apiErrorBody(messageKey, message),
})

/** Writes a {@link MockResponse} from a plain handler, outside the spec router. */
const send = (res: Response, { status, body }: MockResponse): void => {
  res.status(status).json(body)
}

interface CreateMoocApiOptions {
  /**
   * Test-only: the named operationId returns a spec-violating body, exercising the
   * response-validation guard (which must turn it into a 500). Unlike the one-shot
   * {@link MoocMockControls.failNext}, lasts the process.
   */
  injectResponseFault?: string | undefined
  /**
   * Lowest `X-Client-Version` served, as `major.minor.patch`. Unset serves everything, as on
   * the host (MINIMUM_CLIENT_VERSION is None), so the 426 contract needs a minimum to be
   * exercised. With one set, a missing or unparseable header counts as obsolete.
   */
  minimumClientVersion?: string | undefined
  /**
   * Whether an answer without `X-Answer-Proof` is refused (`answer_proof_missing`), as on every
   * host but the plain-HTTP development one. A proof that is sent is verified either way.
   * Defaults to off so suites posting raw answers need none; the standalone server turns it on.
   */
  isAnswerProofRequired?: boolean
  /**
   * Bearer validation, on by default: missing/unknown/expired -> 401 `unauthorized`, lacking
   * the `exercise-services` scope -> 403 `forbidden`. `false` serves without auth.
   */
  requireAuth?: boolean
  /**
   * Origin of every absolute URL the mock hands out (downloads, answer-file claims, share
   * links). Defaults to the env value; createMoocApp overrides it with its bound address so
   * a suite on an ephemeral port gets URLs it can follow.
   */
  baseUrl?: string
}

// Read by every client operation (host: SupportedClient / check_client_version).
const CLIENT_VERSION_HEADER = "x-client-version"

/**
 * `major.minor.patch` as comparable components; missing minor/patch are 0 and non-numeric
 * is unparseable, as on the host.
 */
const parseClientVersion = (version: string): number[] | undefined => {
  const parts = version.trim().split(".")
  const components = [parts[0] ?? "", parts[1] ?? "0", parts[2] ?? "0"].map((part) =>
    /^[0-9]+$/.test(part) ? Number(part) : Number.NaN,
  )
  return components.some((component) => Number.isNaN(component)) ? undefined : components
}

const isAtLeast = (client: number[], minimum: number[]): boolean => {
  for (const [index, component] of client.entries()) {
    const floor = minimum[index] ?? 0
    if (component !== floor) {
      return component > floor
    }
  }
  return true
}

/**
 * The host's obsolete-client rule, as a response to answer with instead of running the
 * operation. Armed only by a minimum; with one set, a missing or unparseable version is obsolete.
 */
const obsoleteClientError = (
  minimumClientVersion: string | undefined,
  advertised: string | undefined,
): MockResponse | undefined => {
  if (minimumClientVersion === undefined) {
    return undefined
  }
  const minimum = parseClientVersion(minimumClientVersion)
  const client = advertised === undefined ? undefined : parseClientVersion(advertised)
  if (minimum && client && isAtLeast(client, minimum)) {
    return undefined
  }
  return apiError(
    "obsolete_client",
    `This client is obsolete; the minimum supported version is ${minimumClientVersion}.`,
  )
}

/** The course the host still has, unless a teacher deleted it. */
const findCourse = (state: MoocMockState, id: string) =>
  state.courseAccessById.get(id) === "deleted"
    ? undefined
    : state.fixtures.courses.find((c) => c.course.id === id)

/** The exam an exercise belongs to, if any. */
const examOfExercise = (state: MoocMockState, exerciseId: string): MoocExamFixture | undefined =>
  state.fixtures.exams.find((exam) =>
    exam.exercises.some((exercise) => exercise.slide.exercise_id === exerciseId),
  )

const isExamAnswerable = (state: MoocMockState, exam: MoocExamFixture): boolean =>
  !state.endedExamIds.has(exam.id)

/** `Exam` as the client API serves it. */
const examView = (exam: MoocExamFixture) => ({
  id: exam.id,
  name: exam.name,
  started_at: exam.startedAt,
  answerable_until: exam.answerableUntil,
})

/**
 * The host's `answerable_exam_or_not_found`: an exam exercise is served only while its exam can
 * still be answered.
 */
const examRefusal = (state: MoocMockState, exerciseId: string): MockResponse | undefined => {
  const exam = examOfExercise(state, exerciseId)
  return exam && !isExamAnswerable(state, exam)
    ? apiError(
        "not_found",
        "This exercise belongs to an exam the user has not started or can no longer answer",
      )
    : undefined
}

/** The course as `GET courses` reports it, with the fields that depend on the student. */
const courseView = (state: MoocMockState, entry: CourseWithExercises) => ({
  ...entry.course,
  url: `${state.baseUrl}/org/test-organization/courses/${entry.course.slug}`,
  is_enrolled: entry.enrolled,
  is_staff: entry.staff,
})

/**
 * How the host refuses the course of `exerciseId`, if it does: a course closed to students
 * 403s (`authorize_access_to_course_material`), and a deleted course takes its exercises along.
 */
const exerciseCourseRefusal = (
  state: MoocMockState,
  exerciseId: string,
): MockResponse | undefined => {
  const courseId = state.courseByExerciseId.get(exerciseId)?.course.id
  switch (courseId && state.courseAccessById.get(courseId)) {
    case "forbidden":
      return courseForbiddenError()
    case "deleted":
      return apiError("not_found", `no such exercise: ${exerciseId}`)
  }
  return undefined
}

const courseForbiddenError = (): MockResponse =>
  apiError(
    "no_access",
    "Unauthorized. Please contact course staff if you believe you should have access.",
  )

/** The exercise the host still has, unless a teacher deleted it. */
const findExercise = (state: MoocMockState, id: string): MoocExerciseFixture | undefined =>
  state.removedExerciseIds.has(id) ? undefined : state.fixtures.exerciseById.get(id)

/** A course's exercises the host still has, in course order. */
const remainingExercises = (state: MoocMockState, course: CourseWithExercises) =>
  course.exercises.filter((e) => !state.removedExerciseIds.has(e.slide.exercise_id))

const scoreMaximumFor = (state: MoocMockState, exerciseId: string): number =>
  state.scoreMaximumByExerciseId.get(exerciseId) ?? 1

/**
 * Exercise services declaring `supports_native_client`, the only ones this API serves. The
 * host reads the live set from `exercise_service_info`; the mock serves one plugin.
 */
const NATIVE_CLIENT_CAPABLE_SLUGS = ["tmc"]

const isClientCapable = (serviceSlug: string): boolean =>
  NATIVE_CLIENT_CAPABLE_SLUGS.includes(serviceSlug)

/**
 * The slide as a native client sees it: tasks of a service that cannot serve it are invisible,
 * so a client never holds a task id that submit would have to reject.
 */
const clientServableSlide = (slide: ExerciseSlide): ExerciseSlide => ({
  ...slide,
  tasks: slide.tasks.filter((task) => isClientCapable(task.exercise_service_slug)),
})

/** A chapter as the host's client API reports it, with what decides its refusals. */
export interface MockChapter {
  id: string
  name: string
  chapter_number: number
  /** The chapter's own deadline, which an exercise without one inherits. */
  deadline: string | null
  /** When the chapter opens; a future one hides its exercises until then. */
  opens_at: string | null
  locking_status: "unlocked" | "completed_and_locked" | "not_unlocked_yet" | null
  /** Why a locked chapter takes no submissions; the host sends one with every locked status. */
  lock?: ChapterLock | null
  /** What `courses/{id}/exercises` reports of the chapter's exercises it leaves out. */
  unserved_exercise_count?: number | null
}

/**
 * The exercise's number as the course's `exercise_numbering` reads, or `undefined` for none:
 * its position among the course's remaining exercises, in the chapter or the whole course,
 * unless a test set one. Exam exercises have none.
 */
const exerciseNumberOf = (state: MoocMockState, exerciseId: string): number | undefined => {
  const course = state.courseByExerciseId.get(exerciseId)
  const mode = course?.course.exercise_numbering ?? "off"
  if (!course || mode === "off" || examOfExercise(state, exerciseId)) {
    return undefined
  }
  const override = state.exerciseNumberOverrides.get(exerciseId)
  if (override !== undefined) {
    return override ?? undefined
  }
  const chapterId = state.chapterByExerciseId.get(exerciseId)?.id
  const counted = remainingExercises(state, course).filter(
    (e) =>
      mode === "course_wide" ||
      state.chapterByExerciseId.get(e.slide.exercise_id)?.id === chapterId,
  )
  const position = counted.findIndex((e) => e.slide.exercise_id === exerciseId)
  return position < 0 || (mode === "per_chapter" && chapterId === undefined)
    ? undefined
    : position + 1
}

const numberFieldOf = (state: MoocMockState, exerciseId: string): { exercise_number?: number } => {
  const number = exerciseNumberOf(state, exerciseId)
  return number === undefined ? {} : { exercise_number: number }
}

/** The slide with its chapter's count of exercises the list leaves out, as that list reports it. */
const withUnservedCount = (state: MoocMockState, slide: ExerciseSlide): ExerciseSlide => {
  const count = state.chapterByExerciseId.get(slide.exercise_id)?.unserved_exercise_count
  return slide.chapter && count !== undefined && count !== null
    ? { ...slide, chapter: { ...slide.chapter, unserved_exercise_count: count } }
    : slide
}

/** Whether the exercise's chapter opens later, which hides the exercise from the student. */
const isInClosedChapter = (state: MoocMockState, exerciseId: string): boolean => {
  const opensAt = state.chapterByExerciseId.get(exerciseId)?.opens_at
  return opensAt !== null && opensAt !== undefined && Date.parse(opensAt) > Date.now()
}

/**
 * The slide with its chapter and effective deadline, as the host's client API serves both:
 * the exercise's own deadline, else its chapter's.
 */
const slideInChapter = (state: MoocMockState, slide: ExerciseSlide): ExerciseSlide => {
  const exam = examOfExercise(state, slide.exercise_id)
  if (exam) {
    return { ...slide, deadline: exam.answerableUntil }
  }
  const numbered = { ...slide, ...numberFieldOf(state, slide.exercise_id) }
  const chapter = state.chapterByExerciseId.get(slide.exercise_id)
  if (!chapter) {
    return numbered
  }
  const { id, name, chapter_number, locking_status, lock } = chapter
  return {
    ...numbered,
    deadline: slide.deadline ?? chapter.deadline,
    chapter: { id, name, chapter_number, locking_status, ...(lock ? { lock } : {}) },
  }
}

/**
 * The host's chapter gates: a chapter that has not opened refuses everything about its
 * exercises; chapter locking, and an exercise it has locked, refuse only answers (`isAnswer`),
 * and never a snapshot.
 */
const chapterRefusal = (
  state: MoocMockState,
  exerciseId: string,
  isAnswer: boolean,
): MockResponse | undefined => {
  if (isInClosedChapter(state, exerciseId)) {
    return apiError("chapter_not_open_yet", "This exercise's chapter is not open yet.")
  }
  if (!isAnswer) {
    return undefined
  }
  switch (state.chapterByExerciseId.get(exerciseId)?.locking_status) {
    case "not_unlocked_yet":
      return apiError(
        "chapter_not_unlocked_yet",
        "Complete and lock the previous chapter to unlock exercises in this chapter.",
      )
    case "completed_and_locked":
      return apiError(
        "chapter_completed_and_locked",
        "The current chapter is locked, and you can no longer submit exercises.",
      )
    default:
      break
  }
  return isExerciseLocked(state, exerciseId)
    ? apiError("exercise_locked", "This exercise is locked, and you can no longer submit it.")
    : undefined
}

/**
 * Where chapter locking has an exercise when a teacher reviews answers before awarding
 * points: graded but awaiting the student's chapter lock, locked awaiting the teacher, or
 * locked with no review pending.
 */
export type MockReview = "awaits_chapter_lock" | "awaits_teacher" | "locked"

const isExerciseLocked = (state: MoocMockState, exerciseId: string): boolean => {
  const review = state.reviewByExerciseId.get(exerciseId)
  return review === "awaits_teacher" || review === "locked"
}

const isEnrolled = (state: MoocMockState, exerciseId: string): boolean =>
  examOfExercise(state, exerciseId) !== undefined ||
  state.courseByExerciseId.get(exerciseId)?.enrolled === true

const notEnrolledError = (): MockResponse =>
  apiError("not_enrolled", "User is not enrolled to this exercise's course")

/** True once a submission has been polled enough that grading has "completed". */
const isGraded = (record: SubmissionRecord): boolean => record.polls > 1

/**
 * The caller's own submissions and snapshots of an exercise, oldest first; the host's list is
 * per-user, so a seeded foreign submission must stay invisible.
 */
const callerEntriesFor = (state: MoocMockState, exerciseId: string): SubmissionRecord[] =>
  (state.submissionsByExercise.get(exerciseId) ?? []).filter((record) => record.owner === "caller")

/**
 * The caller's own graded submissions to an exercise: what progress, the try limit and
 * the reveal rule count. Snapshots count for none of them.
 */
const callerSubmissionsFor = (state: MoocMockState, exerciseId: string): SubmissionRecord[] =>
  callerEntriesFor(state, exerciseId).filter((record) => record.kind === "submission")

/**
 * The host's `verify_user_can_answer_exercise`: a passed effective deadline, then an exhausted
 * per-slide try limit. Returns the refusal, or undefined when the student may still answer.
 */
const answerRefusal = (
  state: MoocMockState,
  exercise: MoocExerciseFixture,
): MockResponse | undefined => {
  const { deadline } = slideInChapter(state, exercise.slide)
  // The host allows a second of slack, so a deadline one tick away is already past.
  if (deadline !== null && Date.now() + 1000 >= Date.parse(deadline)) {
    return apiError("deadline_passed", "Exercise deadline passed.")
  }
  const limit = exercise.maxTriesPerSlide
  if (
    limit !== undefined &&
    callerSubmissionsFor(state, exercise.slide.exercise_id).length >= limit
  ) {
    return apiError("out_of_tries", "You've ran out of tries.")
  }
  return undefined
}

/** The host's `verify_submission_owner`, whose message names the operation refused. */
const foreignSubmissionError = (
  record: SubmissionRecord,
  message: string,
): MockResponse | undefined =>
  record.owner === "caller" ? undefined : apiError("no_access", message)

/**
 * The host's reveal rule (`model_solution_should_be_revealed`): full points, or the slide's
 * try limit used up; staff and courses whose settings reveal solutions get them regardless.
 * The try half counts submissions, not gradings, so it fires on the last allowed try however it
 * scores.
 */
const modelSolutionRevealed = (state: MoocMockState, exercise: MoocExerciseFixture): boolean => {
  const exerciseId = exercise.slide.exercise_id
  const course = state.courseByExerciseId.get(exerciseId)
  if (course?.staff || state.modelSolutionRevealedCourseIds.has(course?.course.id ?? "")) {
    return true
  }
  const records = callerSubmissionsFor(state, exerciseId)
  const limit = exercise.maxTriesPerSlide
  if (limit !== undefined && records.length >= limit) {
    return true
  }
  return records.some(
    (record) =>
      isGraded(record) &&
      outcomeOf(state, record).score_given >= scoreMaximumFor(state, exerciseId),
  )
}

/**
 * The slide as `GET exercises/{id}` serves it, with each task's model solution attached once
 * it may be revealed; the list view never reveals one (host: `client_tasks_from_slide` callers).
 */
const revealModelSolutions = (
  state: MoocMockState,
  exercise: MoocExerciseFixture,
): ExerciseSlide => {
  if (!modelSolutionRevealed(state, exercise)) {
    return exercise.slide
  }
  return {
    ...exercise.slide,
    tasks: exercise.slide.tasks.map((task) => ({
      ...task,
      model_solution_spec: exercise.modelSolution,
    })),
  }
}

/**
 * Terminal grading outcome per exercise fixture, shared by the grading poll and the
 * submissions list so a listed score/progress matches the grading the exercise produces.
 */
const GRADING_OUTCOMES = {
  passing: {
    grading_progress: "FullyGraded",
    score_given: 1,
    feedback_text: "All tests passed",
    // What the tmc service stores: tmc-langs' own RunResult, camelCase.
    feedback_json: {
      status: "PASSED",
      testResults: [
        { name: "HelloTest.greets", successful: true, points: ["1.1"], message: "", exception: [] },
      ],
      logs: {},
    },
  },
  failing: {
    grading_progress: "FullyGraded",
    score_given: 0,
    feedback_text: "Some tests failed",
    feedback_json: {
      status: "TESTS_FAILED",
      testResults: [
        { name: "HelloTest.greets", successful: true, points: [], message: "", exception: [] },
        {
          name: "HelloTest.counts",
          successful: false,
          points: [],
          message: "expected 2 but was 1",
          exception: ["at HelloTest.counts(HelloTest.java:12)"],
        },
      ],
      logs: { stdout: "test output" },
    },
  },
  pendingManual: {
    grading_progress: "PendingManual",
    score_given: 0.5,
    feedback_text: "Awaiting manual grading",
    feedback_json: null,
  },
  // services/tmc/src/server/grade.ts: a compile error still grades (and uses a try); the extras
  // carry `feedback_key`, which the tmc-langs RunResult never has.
  compileFailed: {
    grading_progress: "FullyGraded",
    score_given: 0,
    feedback_text: "Could not compile the submission",
    feedback_json: {
      status: "COMPILE_FAILED",
      testResults: [],
      logs: { stdout: "", stderr: "src/main.py:1: SyntaxError: invalid syntax" },
      feedback_key: "compile_failed",
      validations: null,
      valgrind_failed: false,
    },
  },
  // A run that says nothing about the answer is `Failed`, which uses no try.
  genericError: {
    grading_progress: "Failed",
    score_given: 0,
    feedback_text: "The tests could not be run",
    feedback_json: {
      status: "GENERIC_ERROR",
      testResults: [],
      logs: { stderr: "sandbox error" },
      feedback_key: "generic_error",
      validations: null,
      valgrind_failed: false,
    },
  },
  timedOut: {
    grading_progress: "Failed",
    score_given: 0,
    feedback_text: "Test timed out",
    feedback_json: { feedback_key: "timed_out" },
  },
  // The service's /grade answer before the sandbox run reports; never leaves this state.
  pending: {
    grading_progress: "Pending",
    score_given: 0,
    feedback_text: null,
    feedback_json: null,
  },
} as const

const outcomeOf = (
  state: MoocMockState,
  record: SubmissionRecord,
): (typeof GRADING_OUTCOMES)[keyof typeof GRADING_OUTCOMES] =>
  GRADING_OUTCOMES[gradingOutcomeKey(state, record.exerciseId)]

const gradingOutcomeKey = (state: MoocMockState, exerciseId: string): GradingOutcome =>
  state.gradingOutcomeOverrides.get(exerciseId) ??
  state.fixtures.exerciseById.get(exerciseId)?.gradingOutcome ??
  "passing"

/**
 * The caller's progress on an exercise: attempted once submitted, completed/scored once a
 * submission is polled to its FullyGraded outcome. `standing` follows the host's
 * `derive_exercise_progress`: passed at full points, else out of tries once the limit is used
 * up, whatever the tries scored. Try counts are per slide; every fixture exercise has one.
 */
const exerciseProgress = (state: MoocMockState, exerciseId: string): unknown => {
  const records = callerSubmissionsFor(state, exerciseId)
  const graded = records.filter((r) => isGraded(r))
  const scores = graded.map((r) => outcomeOf(state, r).score_given)
  const scoreMaximum = scoreMaximumFor(state, exerciseId)
  const limit = state.fixtures.exerciseById.get(exerciseId)?.maxTriesPerSlide
  const review = state.reviewByExerciseId.get(exerciseId)
  // The host holds the points back at 0 until the review, whatever the grading gave.
  const pendingReview = review === "locked" ? null : (review ?? null)
  const isPassed = pendingReview === null && scores.some((score) => score >= scoreMaximum)
  const standing = isPassed
    ? "Passed"
    : limit !== undefined && records.length >= limit && pendingReview === null
      ? "OutOfTries"
      : records.length > 0
        ? "Attempted"
        : "NotAttempted"
  return {
    exercise_id: exerciseId,
    score_given: scores.length > 0 && pendingReview === null ? Math.max(...scores) : 0,
    score_maximum: scoreMaximum,
    completed: graded.some((r) => outcomeOf(state, r).grading_progress === "FullyGraded"),
    attempted: records.length > 0,
    standing,
    max_tries: limit ?? null,
    tries_left: limit === undefined ? null : Math.max(limit - records.length, 0),
    pending_teacher_review: pendingReview,
    exercise_locked: isExerciseLocked(state, exerciseId),
    ...numberFieldOf(state, exerciseId),
    ...state.reviewProgressByExerciseId.get(exerciseId),
  }
}

const gradingStatus = (state: MoocMockState, record: SubmissionRecord): unknown => {
  const exam = examOfExercise(state, record.exerciseId)
  if (exam && isExamAnswerable(state, exam)) {
    return "GradingHidden"
  }
  // First poll: not graded yet; later polls: the terminal outcome. Poll-count based, not
  // wall-clock, so tests are not flaky.
  if (!isGraded(record)) {
    return "NoGradingYet"
  }
  const now = new Date().toISOString()
  const fixture = state.fixtures.exerciseById.get(record.exerciseId)
  const outcome = gradingOutcomeKey(state, record.exerciseId)
  const grading = outcomeOf(state, record)
  const pageUrl = fixture?.slide.page_url ?? null
  return {
    Grading: {
      grading_progress: grading.grading_progress,
      score_given: grading.score_given,
      grading_started_at: now,
      grading_completed_at: outcome === "pendingManual" || outcome === "pending" ? null : now,
      feedback_json: grading.feedback_json,
      feedback_text: grading.feedback_text,
      // An exam exercise has neither a course progress nor a page.
      ...(exam
        ? {}
        : {
            exercise_progress: exerciseProgress(state, record.exerciseId),
            submission_page_url: pageUrl === null ? null : `${pageUrl}#${record.exerciseId}`,
          }),
    },
  }
}

/**
 * The host's checks on the slide and task an answer names: both must exist, belong to the
 * exercise in the URL, and be servable to this client. Returns the task, or the refusal.
 */
const answerTarget = (
  state: MoocMockState,
  exerciseId: string,
  body: { exercise_slide_id: string; exercise_task_id: string },
): { task: ExerciseTask | undefined } | MockResponse => {
  // The URL authorizes only the exercise; slide and task ids come from the body, so an
  // unrelated exercise's slide/task must be rejected here (host: verify_slide_and_task_belong).
  const slide = state.slideById.get(body.exercise_slide_id)
  if (!slide) {
    return apiError("not_found", `no such exercise slide: ${body.exercise_slide_id}`)
  }
  const taskSlideId = state.slideIdByTaskId.get(body.exercise_task_id)
  if (!taskSlideId) {
    return apiError("not_found", `no such exercise task: ${body.exercise_task_id}`)
  }
  if (slide.exercise_id !== exerciseId) {
    return apiError(
      "validation_error",
      `Exercise slide ${slide.slide_id} does not belong to exercise ${exerciseId}`,
    )
  }
  if (taskSlideId !== slide.slide_id) {
    return apiError(
      "validation_error",
      `Exercise task ${body.exercise_task_id} does not belong to exercise slide ${slide.slide_id}`,
    )
  }
  const task = slide.tasks.find((candidate) => candidate.task_id === body.exercise_task_id)
  // Listings hide tasks this client cannot be served, so naming one means the id came from
  // elsewhere; persisting it would fail deep in a service that cannot read it (host:
  // verify_task_is_client_capable).
  if (task && !isClientCapable(task.exercise_service_slug)) {
    return apiError(
      "validation_error",
      `Exercise task ${task.task_id} belongs to the exercise service '${task.exercise_service_slug}', which cannot be served to this client`,
    )
  }
  return { task }
}

/** The host's checks on the uploads an answer names, or undefined when they pass. */
const namedUploadsError = (
  state: MoocMockState,
  exerciseId: string,
  fileIds: readonly string[],
): MockResponse | undefined => {
  // Deduplicating instead would list one file twice in a download and hide the client
  // defect (host: verify_uploads_are_distinct).
  const namedOnce = new Set<string>()
  for (const fileId of fileIds) {
    if (namedOnce.has(fileId)) {
      return apiError("duplicate_upload", `Uploaded file ${fileId} was named more than once`)
    }
    namedOnce.add(fileId)
  }
  for (const fileId of fileIds) {
    const upload = state.uploadsById.get(fileId)
    // A file bound to another exercise looks never-uploaded, as on the host: `unknown_upload`.
    if (!upload || upload.exerciseId !== exerciseId) {
      return apiError(
        "unknown_upload",
        `Uploaded file ${fileId} was not uploaded for this exercise by this user`,
      )
    }
    if (upload.expired) {
      return apiError(
        "upload_expired",
        `Uploaded file ${fileId} is no longer available; upload it again`,
      )
    }
  }
  return undefined
}

/**
 * Builds the openapi-backend instance with every client operation handler registered, each
 * reading and writing `state` alone. Handlers return a {@link MockResponse}, which the
 * postResponseHandler validates against the spec before writing.
 */
const createMoocApi = (state: MoocMockState, options: CreateMoocApiOptions): OpenAPIBackend => {
  // `quick` mode skips meta-schema validation of the document, which rejects this valid
  // OpenAPI 3.1 doc (utoipa's `type: [T, "null"]`), while still building the router and
  // validators.
  const definition = JSON.parse(fs.readFileSync(SPEC_PATH, "utf8")) as Document
  const api = new OpenAPIBackend({
    definition,
    quick: true,
    validate: true,
  })

  // Validate every request except the multipart upload: its requestBody is an opaque
  // `type: string` in the spec, which openapi-backend only validates for object/JSON bodies,
  // so it always trips a spurious "missing requestBody". The handler enforces the multipart
  // rules and the postResponseHandler still validates the response. Submit is validated: its
  // body is plain JSON.
  // The constructor boolean-coerces `validate`, so assign the predicate to the property
  // (handleRequest honours a function).
  api.validate = (c: Context) => c.operation?.operationId !== "uploadClientExerciseFiles"

  const fault = options.injectResponseFault

  // Runs before every handler, as the host's SupportedClient extractor does, so an obsolete
  // client's submit records nothing. Returning the 426 rather than writing it keeps it under
  // response validation, proving 426 is documented for the operation.
  const guardClient =
    (handler: (c: Context, req: Request) => MockResponse) =>
    (c: Context, req: Request, res: Response): MockResponse | undefined => {
      const obsolete = obsoleteClientError(
        options.minimumClientVersion,
        req.headers[CLIENT_VERSION_HEADER] as string | undefined,
      )
      if (obsolete) {
        return obsolete
      }
      const operationId = c.operation?.operationId
      const injected =
        operationId === undefined ? undefined : state.failNextByOperation.get(operationId)
      const injectedError = injected === undefined ? undefined : FAULT_ERRORS[injected]
      if (operationId === undefined || injected === undefined || injectedError === undefined) {
        return handler(c, req)
      }
      state.failNextByOperation.delete(operationId)
      // Written past the response validator: an injected 500 is documented nowhere in the
      // spec, so validating it would replace the fault under test with a different one.
      send(res, apiError(injectedError, `injected ${injected} fault for ${operationId}`))
      return undefined
    }

  /** A solved challenge's verdict: its refusal, or the proof (none when not required and unsent). */
  type ProofCheck = MockResponse | { proof: OpenedProof | undefined }

  /**
   * The host's `open`: the `X-Answer-Proof` must carry a solved, unexpired, unspent challenge
   * issued to this user for this exercise. Unsent is `answer_proof_missing` only when required.
   */
  const openAnswerProof = (req: Request, exerciseId: string): ProofCheck => {
    const header = req.headers[ANSWER_PROOF_HEADER]
    if (typeof header !== "string" || header === "") {
      return options.isAnswerProofRequired
        ? apiError(
            "answer_proof_missing",
            "Storing an answer needs a solved challenge in the X-Answer-Proof header.",
          )
        : { proof: undefined }
    }
    const proof = openProof(state.answerProofSecret, header, Date.now())
    if (
      !proof ||
      proof.terms.user_id !== state.currentUserId ||
      proof.terms.exercise_id !== exerciseId ||
      state.spentAnswerProofs.has(proof.signature)
    ) {
      return apiError(
        "answer_proof_invalid",
        "The answer's challenge solution was not accepted. Fetch a new challenge.",
      )
    }
    return { proof }
  }

  /**
   * The host's `verify` for a stored answer: its proof must be for `kind`, and no named upload
   * may await another unspent challenge.
   */
  const verifyAnswerProof = (
    req: Request,
    exerciseId: string,
    kind: AnswerTerms["kind"],
    namedFileIds: readonly string[],
  ): ProofCheck => {
    const opened = openAnswerProof(req, exerciseId)
    if ("status" in opened || !opened.proof) {
      return opened
    }
    if (opened.proof.terms.kind !== kind) {
      return apiError(
        "answer_proof_invalid",
        "The answer's challenge solution was not accepted. Fetch a new challenge.",
      )
    }
    if (state.isNextAnswerProofStale) {
      state.isNextAnswerProofStale = false
      spendAnswerProof(opened.proof)
      return apiError(
        "answer_proof_stale",
        "Sending answers takes more work than when the challenge was issued. Fetch a new challenge and send the answer again.",
      )
    }
    const now = Date.now()
    const isAwaiting = namedFileIds.some((fileId) => {
      const awaited = state.uploadsById.get(fileId)?.proof
      return (
        awaited !== undefined &&
        awaited.signature !== opened.proof?.signature &&
        !state.spentAnswerProofs.has(awaited.signature) &&
        awaited.expiresAtMs > now
      )
    })
    return isAwaiting
      ? apiError(
          "upload_awaits_answer_proof",
          "The answer names an upload whose challenge has not been spent. Upload the files again with this answer's challenge.",
        )
      : opened
  }

  const spendAnswerProof = (proof: OpenedProof | undefined): void => {
    if (proof) {
      state.spentAnswerProofs.set(proof.signature, proof.expiresAtMs)
    }
  }

  const mintShareUrl = (record: SubmissionRecord): string => {
    record.isShared = true
    return `${state.baseUrl}/shared-submissions/${randomUUID()}`
  }

  /** Shared checks and storage of `pastes` and `backups`; a paste also claims a share link. */
  const storeAnswerCopy = (
    c: Context,
    req: Request,
    kind: "paste" | "backup",
  ): MockResponse | SubmissionRecord => {
    const exerciseId = String(c.request.params.id)
    if (!findExercise(state, exerciseId)) {
      return apiError("not_found", `no such exercise: ${exerciseId}`)
    }
    if (examOfExercise(state, exerciseId)) {
      return apiError("not_found", "Exam exercises take no pastes or backups")
    }
    const courseRefused = exerciseCourseRefusal(state, exerciseId)
    if (courseRefused) {
      return courseRefused
    }
    if (!isEnrolled(state, exerciseId)) {
      return notEnrolledError()
    }
    const chapterClosed = chapterRefusal(state, exerciseId, false)
    if (chapterClosed) {
      return chapterClosed
    }
    const body = c.request.requestBody as {
      exercise_slide_id: string
      exercise_task_id: string
      data_files: string[]
    }
    const target = answerTarget(state, exerciseId, body)
    if ("status" in target) {
      return target
    }
    const checked = verifyAnswerProof(
      req,
      exerciseId,
      kind === "paste" ? "answer" : "backup",
      body.data_files,
    )
    if ("status" in checked) {
      return checked
    }
    const uploadError = namedUploadsError(state, exerciseId, body.data_files)
    if (uploadError) {
      return uploadError
    }
    // Last, so a request refused for another reason uses no quota.
    const refused = kind === "paste" ? claimPasteQuota(state, exerciseId) : undefined
    if (refused) {
      return refused
    }
    spendAnswerProof(checked.proof)
    return retainSubmission(state, exerciseId, body.data_files, "caller", kind)
  }

  const operations: Record<string, (c: Context, req: Request) => MockResponse> = {
    // GET /api/v0/exercise-services/client/me
    getClientCurrentUser: (): MockResponse =>
      ok(
        state.currentUserId === MOCK_DEFAULT_USER_ID
          ? { id: state.currentUserId, name: MOCK_USER_NAME, email: MOCK_USER_EMAIL }
          : { id: state.currentUserId, email: `${state.currentUserId}@example.com` },
      ),

    // GET /api/v0/exercise-services/client/courses
    getClientCourses: (): MockResponse => {
      if (fault === "getClientCourses") {
        // id must be a uuid + required fields missing -> spec violation
        return ok([{ id: 42 }])
      }
      return ok(
        state.fixtures.courses
          .filter((c) => (c.enrolled || c.staff) && findCourse(state, c.course.id))
          .map((c) => courseView(state, c)),
      )
    },

    // GET /api/v0/exercise-services/client/courses/{id}
    getClientCourse: (c: Context): MockResponse => {
      const id = String(c.request.params.id)
      const found = findCourse(state, id)
      if (!found) {
        return apiError("not_found", `no such course: ${id}`)
      }
      if (state.courseAccessById.get(id) === "forbidden") {
        return courseForbiddenError()
      }
      return ok(courseView(state, found))
    },

    // GET /api/v0/exercise-services/client/courses/{id}/exercises
    getClientCourseExercises: (c: Context): MockResponse => {
      const id = String(c.request.params.id)
      const found = findCourse(state, id)
      if (!found) {
        return apiError("not_found", `no such course: ${id}`)
      }
      if (state.courseAccessById.get(id) === "forbidden") {
        return courseForbiddenError()
      }
      // A slide with no servable task is dropped from the listing, as the host's `if !tasks.is_empty()` does.
      return ok(
        remainingExercises(state, found)
          .filter((e) => !isInClosedChapter(state, e.slide.exercise_id))
          .map((e) => ({
            ...clientServableSlide(slideInChapter(state, e.slide)),
            model_solution_revealed: modelSolutionRevealed(state, e),
          }))
          .map((slide) => withUnservedCount(state, slide))
          .filter((slide) => slide.tasks.length > 0),
      )
    },

    // GET /api/v0/exercise-services/client/courses/{id}/progress
    getClientCourseProgress: (c: Context): MockResponse => {
      const id = String(c.request.params.id)
      const found = findCourse(state, id)
      if (!found) {
        return apiError("not_found", `no such course: ${id}`)
      }
      if (state.courseAccessById.get(id) === "forbidden") {
        return courseForbiddenError()
      }
      // One entry per exercise, zeroed when untouched, like the real backend; those of a
      // chapter that opens later are under it in `closed_chapters`.
      const exercises = remainingExercises(state, found)
      const isClosed = (e: MoocExerciseFixture): boolean =>
        isInClosedChapter(state, e.slide.exercise_id)
      const open = exercises.filter((e) => !isClosed(e))
      const closed = exercises.filter((e) => isClosed(e))
      const closedChapters = new Map<string, { chapter: MockChapter; exerciseIds: string[] }>()
      for (const e of closed) {
        const chapter = state.chapterByExerciseId.get(e.slide.exercise_id)
        if (!chapter) {
          continue
        }
        const entry = closedChapters.get(chapter.id) ?? { chapter, exerciseIds: [] }
        entry.exerciseIds.push(e.slide.exercise_id)
        closedChapters.set(chapter.id, entry)
      }
      return ok({
        course_id: found.course.id,
        exercises: open.map((e) => exerciseProgress(state, e.slide.exercise_id)),
        closed_chapters: [...closedChapters.values()].map(({ chapter, exerciseIds }) => ({
          id: chapter.id,
          name: chapter.name,
          chapter_number: chapter.chapter_number,
          opens_at: chapter.opens_at,
          exercises: exerciseIds.map((exerciseId) => exerciseProgress(state, exerciseId)),
        })),
      })
    },

    // GET /api/v0/exercise-services/client/exams
    getClientExams: (): MockResponse =>
      ok(
        state.fixtures.exams
          .filter(
            (exam) =>
              isExamAnswerable(state, exam) &&
              exam.exercises.some((e) => clientServableSlide(e.slide).tasks.length > 0),
          )
          .map((exam) => examView(exam)),
      ),

    // GET /api/v0/exercise-services/client/exams/{id}/exercises
    getClientExamExercises: (c: Context): MockResponse => {
      const id = String(c.request.params.id)
      const exam = state.fixtures.exams.find((candidate) => candidate.id === id)
      if (!exam || !isExamAnswerable(state, exam)) {
        return apiError(
          "not_found",
          "No such exam, or the user has not started it or can no longer answer it",
        )
      }
      return ok(
        exam.exercises
          .map((e) => clientServableSlide(slideInChapter(state, e.slide)))
          .filter((slide) => slide.tasks.length > 0),
      )
    },

    // GET /api/v0/exercise-services/client/exercises/{id}
    getClientExercise: (c: Context): MockResponse => {
      const id = String(c.request.params.id)
      const exercise = findExercise(state, id)
      if (!exercise) {
        // Unknown exercise id: get_by_id yields RecordNotFound -> 404, distinct from the
        // not-enrolled 422 below.
        return apiError("not_found", `no such exercise: ${id}`)
      }
      const examRefused = examRefusal(state, id)
      if (examRefused) {
        return examRefused
      }
      const courseRefused = exerciseCourseRefusal(state, id)
      if (courseRefused) {
        return courseRefused
      }
      if (!isEnrolled(state, id)) {
        // The slide resolves but its course context is inaccessible: a BadRequest mapping to
        // 422 `not_enrolled` (domain/error.rs), which the spec documents.
        return notEnrolledError()
      }
      const closed = chapterRefusal(state, id, false)
      if (closed) {
        return closed
      }
      // Exams reveal no model solutions.
      const isExam = examOfExercise(state, id) !== undefined
      const slide = {
        ...clientServableSlide(
          slideInChapter(state, isExam ? exercise.slide : revealModelSolutions(state, exercise)),
        ),
        model_solution_revealed: !isExam && modelSolutionRevealed(state, exercise),
      }
      if (slide.tasks.length === 0) {
        // The exercise exists and the student is on its course, but nothing in it can be
        // rendered here: the host reports 404, not 422.
        return apiError("not_found", "No task of this exercise can be served to this client")
      }
      return ok(slide)
    },

    // GET /api/v0/exercise-services/client/exercises/{id}/answer-challenge
    getClientAnswerChallenge: (c: Context): MockResponse => {
      const exerciseId = String(c.request.params.id)
      if (!findExercise(state, exerciseId)) {
        return apiError("not_found", `no such exercise: ${exerciseId}`)
      }
      const refused =
        examRefusal(state, exerciseId) ??
        exerciseCourseRefusal(state, exerciseId) ??
        chapterRefusal(state, exerciseId, false)
      if (refused) {
        return refused
      }
      const armed = state.armedAnswerChallenge
      state.armedAnswerChallenge = undefined
      const work = armed?.work ?? ANSWER_CHALLENGE_WORK
      // As the host draws it: within half to one and a half times the expected work.
      const counter = Math.floor(work / 2 + Math.random() * (work + 1))
      const lifetime = armed?.expiresInSeconds ?? ANSWER_CHALLENGE_LIFETIME_SECONDS
      const expiresAtSeconds = Math.floor(Date.now() / 1000) + lifetime
      const challenge = createChallenge({
        secret: state.answerProofSecret,
        cost: ANSWER_CHALLENGE_COST,
        counter,
        expiresAtSeconds,
        terms: {
          kind: c.request.query.kind === "backup" ? "backup" : "answer",
          challenge_id: randomUUID(),
          user_id: state.currentUserId,
          exercise_id: exerciseId,
          work,
          is_free: false,
        },
      })
      state.issuedAnswerProofCount += 1
      return ok({
        challenge,
        expected_work: work,
        expires_at: new Date(expiresAtSeconds * 1000).toISOString(),
        expires_in_seconds: lifetime,
        slowdown: armed?.slowdown ?? "none",
        ...(armed?.reason ? { reason: armed.reason } : {}),
      })
    },

    // POST /api/v0/exercise-services/client/exercises/{id}/files  (multipart)
    uploadClientExerciseFiles: (c: Context, req: Request): MockResponse => {
      const exerciseId = String(c.request.params.id)
      const exercise = findExercise(state, exerciseId)
      if (!exercise) {
        return apiError("not_found", `no such exercise: ${exerciseId}`)
      }
      // The host runs both checks BEFORE reading the multipart stream, so an upload is refused
      // for the reason a submit would be. Stored objects outlive the request, hence the gate.
      // A snapshot is accepted past the deadline and out of tries, so its files are too.
      const examRefused = examRefusal(state, exerciseId)
      if (examRefused) {
        return examRefused
      }
      if (examOfExercise(state, exerciseId) && c.request.query.for === "snapshot") {
        return apiError("not_found", "Exam exercises take no pastes or backups")
      }
      const courseRefused = exerciseCourseRefusal(state, exerciseId)
      if (courseRefused) {
        return courseRefused
      }
      if (!isEnrolled(state, exerciseId)) {
        return notEnrolledError()
      }
      const isSnapshot = c.request.query.for === "snapshot"
      const refusal =
        chapterRefusal(state, exerciseId, !isSnapshot) ??
        (isSnapshot ? undefined : answerRefusal(state, exercise))
      if (refusal) {
        return refusal
      }

      const checked = openAnswerProof(req, exerciseId)
      if ("status" in checked) {
        return checked
      }

      // Multipart rule violations are `controller_err!(BadRequest, …)` on the host: 422
      // `validation_error`, NOT 400.
      const files = (req.files as MulterFile[] | undefined) ?? []
      // Parts multer classified as plain fields (no filename). Checked before the file rules
      // because the host's per-part order cannot be recovered once multer splits `files` from
      // `body`. NB multer 2.x silently DROPS a file part with an empty filename, so that
      // variant cannot be rejected.
      if (Object.keys((req.body ?? {}) as Record<string, unknown>).length > 0) {
        return apiError(
          "validation_error",
          "Every exercise upload part must be a file with a filename",
        )
      }
      let batchBytes = 0
      const seenFieldNames = new Set<string>()
      for (const [index, file] of files.entries()) {
        // Per-part, as the host counts: an over-limit and malformed batch reports the
        // malformed part.
        if (index >= MAX_UPLOAD_FILES) {
          return apiError(
            "validation_error",
            `A maximum of ${MAX_UPLOAD_FILES} files can be uploaded at once`,
          )
        }
        if (!UUID_PATTERN.test(file.fieldname)) {
          return apiError("validation_error", "Each exercise upload field name must be a UUID")
        }
        if (seenFieldNames.has(file.fieldname)) {
          return apiError("validation_error", "Duplicate exercise upload field id")
        }
        seenFieldNames.add(file.fieldname)
        // No per-file size check: multer's `fileSize` limit aborts such a part first and the
        // error middleware answers with the host's message. Only the batch total is checked here.
        batchBytes += file.buffer.length
        if (batchBytes > MAX_UPLOAD_BATCH_BYTES) {
          return apiError("validation_error", UPLOAD_TOO_LARGE_MESSAGE)
        }
      }
      if (files.length === 0) {
        return apiError("validation_error", "At least one file must be uploaded")
      }

      const reaped = state.expireNextUpload
      state.expireNextUpload = false
      const stored = files.map((file) => retainUpload(state, exerciseId, file, reaped))
      const { proof } = checked
      if (proof) {
        for (const record of stored) {
          record.proof = { signature: proof.signature, expiresAtMs: proof.expiresAtMs }
        }
      }
      return ok({ data_files: stored.map((record) => answerFile(state, record)) })
    },

    // POST /api/v0/exercise-services/client/exercises/{id}/submit  (JSON)
    submitClientExercise: (c: Context, req: Request): MockResponse => {
      const exerciseId = String(c.request.params.id)
      const exercise = findExercise(state, exerciseId)
      if (!exercise) {
        return apiError("not_found", `no such exercise: ${exerciseId}`)
      }
      const examRefused = examRefusal(state, exerciseId)
      if (examRefused) {
        return examRefused
      }
      const courseRefused = exerciseCourseRefusal(state, exerciseId)
      if (courseRefused) {
        return courseRefused
      }
      if (!isEnrolled(state, exerciseId)) {
        // As in getClientExercise; the spec documents this 422 on submit too.
        return notEnrolledError()
      }
      const chapterClosed = chapterRefusal(state, exerciseId, true)
      if (chapterClosed) {
        return chapterClosed
      }
      // Request validation enforced the body shape. Only slide and task are required; omitting
      // all three answer members is a valid JSON answer of `null`.
      const body = c.request.requestBody as {
        exercise_slide_id: string
        exercise_task_id: string
        answer_kind?: "json" | "file" | null
        data_json?: unknown
        data_files?: string[] | null
      }
      const target = answerTarget(state, exerciseId, body)
      if ("status" in target) {
        return target
      }
      const { task } = target
      // Answer shapes the flat body allows but the answer model does not, checked in the host's
      // order (domain/exercises.rs: verify_named_uploads): after slide/task ownership, before
      // per-upload checks.
      const namedFiles = body.data_files ?? []
      const isJsonAnswer = (body.answer_kind ?? "json") === "json"
      if (isJsonAnswer) {
        if (namedFiles.length > 0) {
          return apiError(
            "validation_error",
            "A json answer cannot name uploaded files. Send answer_kind 'file' to submit files.",
          )
        }
      } else if (namedFiles.length === 0) {
        return apiError("validation_error", "A file answer must name at least one uploaded file.")
      }
      // The mock runs no exercise service, so plugin answer validation is a blind spot except
      // here: a tmc answer IS its archive, and the host takes a fileless one and fails it at
      // grading. The mock refuses at submit, keeping seedFilelessSubmission the only route to
      // a submission with no files.
      if (isJsonAnswer && task?.exercise_service_slug === "tmc") {
        return apiError(
          "validation_error",
          "The tmc exercise service cannot grade an answer that names no files.",
        )
      }
      const uploadError = namedUploadsError(state, exerciseId, namedFiles)
      if (uploadError) {
        return uploadError
      }
      const checked = verifyAnswerProof(req, exerciseId, "answer", namedFiles)
      if ("status" in checked) {
        return checked
      }
      // After the proof check, as on the host, where grading enforces the deadline and try
      // limit before the proof is spent.
      const refusal = answerRefusal(state, exercise)
      if (refusal) {
        return refusal
      }
      spendAnswerProof(checked.proof)
      const record = retainSubmission(state, exerciseId, namedFiles)
      return ok({
        task_submission_id: record.taskSubmissionId,
        slide_submission_id: record.slideSubmissionId,
      })
    },

    // POST /api/v0/exercise-services/client/exercises/{id}/pastes  (JSON)
    createClientAnswerPaste: (c: Context, req: Request): MockResponse => {
      const stored = storeAnswerCopy(c, req, "paste")
      if ("status" in stored) {
        return stored
      }
      return ok({ paste_url: mintShareUrl(stored) })
    },

    // POST /api/v0/exercise-services/client/exercises/{id}/backups  (JSON)
    createClientAnswerBackup: (c: Context, req: Request): MockResponse => {
      const stored = storeAnswerCopy(c, req, "backup")
      if ("status" in stored) {
        return stored
      }
      dropBackupsOverCap(state, stored.exerciseId)
      return ok({ backup_id: stored.slideSubmissionId })
    },

    // GET /api/v0/exercise-services/client/submissions/{id}/grading
    // (id = exercise-task-submission id, from submit)
    getClientSubmissionGrading: (c: Context): MockResponse => {
      const id = String(c.request.params.id)
      const record = state.submissionsByTaskId.get(id)
      if (!record) {
        // Unknown submission: get_by_id yields RecordNotFound -> 404, as the spec documents.
        return apiError("not_found", `no such submission: ${id}`)
      }
      const foreign = foreignSubmissionError(
        record,
        "Cannot view another user's submission grading",
      )
      if (foreign) {
        return foreign
      }
      record.polls += 1
      return ok(gradingStatus(state, record))
    },

    // GET /api/v0/exercise-services/client/exercises/{id}/submissions
    getClientExerciseSubmissions: (c: Context): MockResponse => {
      const exerciseId = String(c.request.params.id)
      const records = callerEntriesFor(state, exerciseId)
      // Newest first; `id` is the slide-submission or snapshot id. A graded submission reports
      // the exercise's grading outcome; an ungraded one and every snapshot report nulls.
      const items = [...records].toReversed().map((record) => {
        const exam = examOfExercise(state, exerciseId)
        const graded =
          record.kind === "submission" &&
          isGraded(record) &&
          !(exam && isExamAnswerable(state, exam))
        const outcome = outcomeOf(state, record)
        return {
          id: record.slideSubmissionId,
          exercise_id: record.exerciseId,
          created_at: record.createdAt,
          score_given: graded ? outcome.score_given : null,
          grading_progress: graded ? outcome.grading_progress : null,
          kind: record.kind,
          is_shared: record.isShared,
        }
      })
      return ok(items)
    },

    // GET /api/v0/exercise-services/client/submissions/{id}/download
    // (id = exercise-slide-submission id, from the submissions list or submit)
    downloadClientSubmission: (c: Context): MockResponse => {
      const id = String(c.request.params.id)
      const record = state.submissionsBySlideId.get(id)
      if (!record) {
        return apiError("not_found", `no such submission: ${id}`)
      }
      const foreign = foreignSubmissionError(record, "Cannot download another user's submission")
      if (foreign) {
        return foreign
      }
      // A submission made from no files is a 200 with an empty list, not a 404: the host
      // resolves this from its own upload records. Its join filters soft-deleted rows, so an
      // explicitly reaped file drops out (retention never drops a submission's own uploads,
      // see retainUpload). Order numbers are positions in the answer as submitted, so a
      // reaped file leaves a gap rather than renumbering survivors.
      const data_files = record.fileIds
        .map((fileId, orderNumber) => ({ upload: state.uploadsById.get(fileId), orderNumber }))
        .filter(
          (entry): entry is { upload: UploadRecord; orderNumber: number } =>
            entry.upload !== undefined && !entry.upload.expired,
        )
        .map((entry) => answerFile(state, entry.upload, entry.orderNumber))
      return ok({ data_files })
    },

    // POST /api/v0/exercise-services/client/submissions/{id}/share
    // (id = exercise-slide-submission id)
    shareClientSubmission: (c: Context): MockResponse => {
      const id = String(c.request.params.id)
      const record = state.submissionsBySlideId.get(id)
      // Another user's submission, a paste and a backup are all "not yours" to the host.
      if (!record || record.owner !== "caller" || record.kind !== "submission") {
        return apiError("not_found", `no such submission: ${id}`)
      }
      const limited = claimShareLink(state)
      if (limited) {
        return limited
      }
      return ok({ paste_url: mintShareUrl(record) })
    },
  }

  api.register(
    Object.fromEntries(
      Object.entries(operations).map(([operationId, handler]) => [
        operationId,
        guardClient(handler),
      ]),
    ),
  )

  // Unknown route: 404. Written directly, so the postResponseHandler skips it.
  api.register("notFound", (_c: Context, _req: Request, res: Response) =>
    res.status(404).json({ error: "no such exercise-services client endpoint" }),
  )

  // Request failed spec validation: loud 400 (catches the CLI drifting).
  api.register("validationFail", (c: Context, _req: Request, res: Response) =>
    res.status(400).json({ error: "request failed spec validation", details: c.validation.errors }),
  )

  // Operation with no handler: 501.
  api.register("notImplemented", (_c: Context, _req: Request, res: Response) =>
    res.status(501).json({ error: "not implemented in mock" }),
  )

  // Validates every mock response against the spec; a violation is mock/spec drift and fails
  // loudly (500). Handlers that already wrote the response (notFound etc.) are skipped.
  api.register("postResponseHandler", (c: Context, _req: Request, res: Response) => {
    if (res.headersSent) {
      return
    }
    const { status, body } = c.response as MockResponse
    if (c.operation?.operationId) {
      const validation = c.api.validateResponse(body, c.operation, status)
      if (validation.errors) {
        console.error(
          `[mooc-mock] response for ${c.operation.operationId} failed spec validation:`,
          JSON.stringify(validation.errors),
        )
        return res.status(500).json({
          error: "mock response failed spec validation",
          operationId: c.operation.operationId,
          details: validation.errors,
        })
      }
    }
    for (const [name, value] of Object.entries((c.response as MockResponse).headers ?? {})) {
      res.setHeader(name, value)
    }
    if (body === undefined) {
      return res.status(status).end()
    }
    return res.status(status).json(body)
  })

  api.init()
  return api
}

/** The subset of multer's file shape the upload handler reads. */
interface MulterFile {
  fieldname: string
  originalname: string
  mimetype: string
  buffer: Buffer
}

// The host's upload limits (controllers/helpers/file_uploading.rs), so a client exceeding them
// fails here too.
const MAX_UPLOAD_FILES = 10
const MAX_UPLOAD_FILE_BYTES = 100 * 1024 * 1024
const MAX_UPLOAD_BATCH_BYTES = 100 * 1024 * 1024
const UPLOAD_TOO_LARGE_MESSAGE = "Exercise upload exceeds the 100 MiB per-file or batch limit"

// The host requires every multipart field name to be a UUID the client picked.
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

// An answer file's `url` is a one-hour capability the host mints fresh on every response and
// redirects to the object store (base/src/jwt.rs, controllers/files.rs: redirect_claimed_file).
// Clients must treat it as opaque, not persist it, and follow the redirect, so the mock makes
// it opaque and expiring.
//
// An HMAC rather than a JWT: the client never inspects it, and forging one is the only thing
// a test could want that a JWT library would make harder.
const DOWNLOAD_CLAIM_PARAM = "download-claim"
const DOWNLOAD_CLAIM_SECRET = "mooc-mock-download-claim"
const DOWNLOAD_CLAIM_LIFETIME_SECONDS = 60 * 60

const signClaim = (fileUploadId: string, expiresAt: number): string =>
  createHmac("sha256", DOWNLOAD_CLAIM_SECRET).update(`${fileUploadId}.${expiresAt}`).digest("hex")

/** The `url` an answer file is read through, claim minted here and now. */
const claimedFileUrl = (state: MoocMockState, fileUploadId: string): string => {
  const expiresAt = Math.floor(Date.now() / 1000) + DOWNLOAD_CLAIM_LIFETIME_SECONDS
  const claim = `${expiresAt}.${signClaim(fileUploadId, expiresAt)}`
  return `${state.baseUrl}/api/v0/files/claimed/${fileUploadId}?${DOWNLOAD_CLAIM_PARAM}=${claim}`
}

/** Whether `claim` authorizes `fileUploadId` right now. */
const claimAuthorizes = (claim: string, fileUploadId: string): boolean => {
  const [expiresAt, mac] = claim.split(".")
  if (!expiresAt || !mac || !/^[0-9]+$/.test(expiresAt)) {
    return false
  }
  if (Number(expiresAt) <= Math.floor(Date.now() / 1000)) {
    return false
  }
  // The claim names one file, so a claim for another one must not open this one.
  const expected = signClaim(fileUploadId, Number(expiresAt))
  return mac.length === expected.length && timingSafeEqual(Buffer.from(mac), Buffer.from(expected))
}

// `files` is one over the limit so a just-over batch reaches the handler and gets the host's
// own message. `fileSize` matches the host's per-file cap; the error middleware below maps
// multer's abort to the host's message, so the handler has no per-file check.
const upload = multer({
  limits: { fileSize: MAX_UPLOAD_FILE_BYTES, files: MAX_UPLOAD_FILES + 1 },
})

// Host messages for the limits multer enforces before the handler runs.
const MULTER_ERROR_MESSAGES: Record<string, string> = {
  LIMIT_FILE_SIZE: UPLOAD_TOO_LARGE_MESSAGE,
  LIMIT_FILE_COUNT: `A maximum of ${MAX_UPLOAD_FILES} files can be uploaded at once`,
}

/** Path prefix the host stores client uploads under (`CLIENT_UPLOAD_PATH_PREFIX`). */
const CLIENT_UPLOAD_PATH_PREFIX = "exercise-services-client"

// Caps retained uploads, evicting oldest first. Uploads a submission was made from are spared
// even past the cap, as the host's reaper spares them (`NOT EXISTS …
// exercise_task_submission_files`): evicting one would turn a later restore into a no-op.
const MAX_RETAINED_UPLOADS = 32

const isOptionalNumber = (value: unknown): boolean =>
  value === undefined || typeof value === "number"

// Minimal cost and work keep a client's solve instant.
const ANSWER_CHALLENGE_COST = 1
const ANSWER_CHALLENGE_WORK = 4
const ANSWER_CHALLENGE_LIFETIME_SECONDS = 300

/**
 * An upload as the wire reports it. `orderNumber` is the file's position in its answer, null
 * for an upload not yet part of one (every file the upload endpoint returns).
 */
const answerFile = (
  state: MoocMockState,
  stored: UploadRecord,
  orderNumber: number | null = null,
) => ({
  id: stored.id,
  name: stored.name,
  mime: stored.mime,
  size_bytes: stored.sizeBytes,
  order_number: orderNumber,
  url: claimedFileUrl(state, stored.id),
})

/**
 * Records one uploaded part under a freshly minted `id`, never the client's field name;
 * see {@link UploadRecord.id}.
 */
const retainUpload = (
  state: MoocMockState,
  exerciseId: string,
  file: MulterFile,
  reaped: boolean,
): UploadRecord => {
  const storedName = randomUUID().replaceAll("-", "")
  const record: UploadRecord = {
    id: randomUUID(),
    name: file.originalname,
    mime: file.mimetype,
    sizeBytes: file.buffer.length,
    storedName,
    exerciseId,
    expired: reaped,
  }
  state.uploadsById.set(record.id, record)
  if (!reaped) {
    state.uploadBytesByStoredName.set(storedName, file.buffer)
  }
  evictOldUploads(state)
  return record
}

/** Ids named by some submission or snapshot, which retention must not evict. */
const submittedUploadIds = (state: MoocMockState): Set<string> => {
  const ids = new Set<string>()
  for (const submission of state.submissionsBySlideId.values()) {
    for (const fileId of submission.fileIds) {
      ids.add(fileId)
    }
  }
  return ids
}

const evictOldUploads = (state: MoocMockState): void => {
  if (state.uploadsById.size <= MAX_RETAINED_UPLOADS) {
    return
  }
  const submitted = submittedUploadIds(state)
  for (const [id, evicted] of state.uploadsById) {
    if (state.uploadsById.size <= MAX_RETAINED_UPLOADS) {
      return
    }
    if (submitted.has(id)) {
      continue
    }
    state.uploadsById.delete(id)
    state.uploadBytesByStoredName.delete(evicted.storedName)
  }
}

/**
 * Mounts the mooc mock onto an existing Express app:
 *   - `/api/v0/exercise-services/client/*` -> spec-routed, validated client API
 *   - `/mooc-archives/*` -> the .tar.zst stub archives behind each exercise's
 *     `stub_download_url`.
 *   - `/api/v0/files/claimed/:id` -> redirects an answer file's claim URL to the object;
 *     `/api/v0/files/<prefix>/:name` serves it.
 * The archive and file routes are spec-exempt: they are file-store URLs, not client API routes.
 */
export const registerMoocRoutes = (
  app: Express,
  options: CreateMoocApiOptions = {},
): MoocMockControls => {
  const state = createMoocMockState(options.baseUrl ?? DEFAULT_MOOC_MOCK_BASE_URL)
  const api = createMoocApi(state, options)
  const controls = createMoocMockControls(
    state,
    (operationId) => api.getOperation(operationId) !== undefined,
  )
  app.locals.moocMock = controls

  // Spec-exempt archive route (see doc comment above).
  app.get("/mooc-archives/:archive", (req, res, next) => {
    const fault = state.failNextArchive
    if (fault) {
      state.failNextArchive = undefined
      setTimeout(() => res.status(500).send("injected archive fault"), fault.delayMs)
      return
    }
    const archive = req.params.archive.replace(/\.tar\.zst$/, "")
    const exercise = state.fixtures.exerciseByArchiveSlug.get(archive)
    if (!exercise || !fs.existsSync(exercise.sourceDir)) {
      return next()
    }
    const delayMs = state.delayNextArchiveMs ?? 0
    state.delayNextArchiveMs = undefined
    setTimeout(() => {
      buildTarZst(exercise.sourceDir)
        .then((bytes) => {
          res.setHeader("Content-Type", "application/octet-stream")
          res.send(bytes)
        })
        .catch(next)
    }, delayMs)
  })

  // Spec-exempt claim route: resolves an answer file's `url` to the object
  // (controllers/files.rs: redirect_claimed_file). The Location is RELATIVE, as the host's
  // is, so a client reaching the mock by any name still follows it.
  app.get("/api/v0/files/claimed/:id", (req, res, next) => {
    const claim = req.query[DOWNLOAD_CLAIM_PARAM]
    if (typeof claim !== "string") {
      // actix's query extractor rejects the missing parameter before the handler.
      return res.status(400).json(apiErrorBody("validation_error", "Missing download claim"))
    }
    if (!claimAuthorizes(claim, req.params.id)) {
      const rejected = apiError("validation_error", "Download claim does not authorize this file")
      return res.status(rejected.status).json(rejected.body)
    }
    const stored = state.uploadsById.get(req.params.id)
    if (!stored || !state.uploadBytesByStoredName.has(stored.storedName)) {
      return next()
    }
    res.setHeader("cache-control", "max-age=300, private")
    return res.redirect(302, `/api/v0/files/${CLIENT_UPLOAD_PATH_PREFIX}/${stored.storedName}`)
  })

  // Spec-exempt file-store route serving a client upload's exact bytes, so an old-submission
  // download returns THAT submission's content and the restore flow is testable end to end.
  // The host's upload URLs have this shape (`/api/v0/files/<prefix>/<random>`).
  app.get(`/api/v0/files/${CLIENT_UPLOAD_PATH_PREFIX}/:name`, (req, res, next) => {
    const bytes = state.uploadBytesByStoredName.get(req.params.name)
    if (!bytes) {
      return next()
    }
    res.setHeader("Content-Type", "application/octet-stream")
    res.send(bytes)
  })

  // First on the app, so it precedes the tmc mock's routes mounted after this one.
  app.use((req, _res, next) => {
    const isControl = /^\/(mooc|tmc)-mock\//.test(req.path)
    if (state.areConnectionsDropped && !isControl) {
      req.socket.destroy()
      return
    }
    next()
  })

  // The /mooc-mock/* control routes sit on the app, outside the bearer middleware: a test
  // drives them before it holds a token. They parse their own JSON bodies, as the OAuth
  // routes parse form bodies.
  const json = express.json()

  // Spec-exempt observation route; see MoocMockState's auth-observation members.
  app.get("/mooc-mock/auth-state", (_req, res) => {
    res.json({
      lastAuthorization: state.lastAuthorization,
      lastClientVersion: state.lastClientVersion,
      authenticatedRequestCount: state.authenticatedRequestCount,
    })
  })

  // Spec-exempt reset route, so an out-of-process consumer sharing one long-lived mock
  // (notably the Playwright fixtures) can isolate each test.
  app.post("/mooc-mock/reset", (_req, res) => {
    controls.reset()
    res.status(204).end()
  })

  // Spec-exempt seeding route for out-of-process consumers; see
  // {@link MoocMockControls.seedFilelessSubmission}.
  app.post("/mooc-mock/seed-fileless-submission", json, (req, res) => {
    const exerciseId = String((req.body as { exercise_id?: unknown })?.exercise_id ?? "")
    const seeded = controls.seedFilelessSubmission(exerciseId)
    if (!seeded) {
      res.status(404).json({ error: `no such exercise: ${exerciseId}` })
      return
    }
    res.json({
      task_submission_id: seeded.taskSubmissionId,
      slide_submission_id: seeded.slideSubmissionId,
    })
  })

  // Spec-exempt seeding route for out-of-process consumers; see
  // {@link MoocMockControls.seedForeignSubmission}.
  app.post("/mooc-mock/seed-foreign-submission", json, (req, res) => {
    const exerciseId = String((req.body as { exercise_id?: unknown })?.exercise_id ?? "")
    const seeded = controls.seedForeignSubmission(exerciseId)
    if (!seeded) {
      res.status(404).json({ error: `no such exercise: ${exerciseId}` })
      return
    }
    res.json({
      task_submission_id: seeded.taskSubmissionId,
      slide_submission_id: seeded.slideSubmissionId,
    })
  })

  // Spec-exempt enrollment switch for out-of-process consumers; see
  // {@link MoocMockControls.setEnrolled}.
  app.post("/mooc-mock/set-enrolled", json, (req, res) => {
    const { course_id: courseId, enrolled } = (req.body ?? {}) as {
      course_id?: unknown
      enrolled?: unknown
    }
    if (typeof courseId !== "string" || typeof enrolled !== "boolean") {
      res.status(400).json({ error: "course_id must be a string and enrolled a boolean" })
      return
    }
    if (!controls.setEnrolled(courseId, enrolled)) {
      res.status(404).json({ error: `no such course: ${courseId}` })
      return
    }
    res.status(204).end()
  })

  app.post("/mooc-mock/set-course-access", json, (req, res) => {
    const { course_id: courseId, access } = (req.body ?? {}) as {
      course_id?: unknown
      access?: unknown
    }
    const accesses: unknown[] = ["open", "forbidden", "deleted"] satisfies MockCourseAccess[]
    if (typeof courseId !== "string" || !accesses.includes(access)) {
      res.status(400).json({
        error: "course_id must be a string and access one of " + JSON.stringify(accesses),
      })
      return
    }
    if (!controls.setCourseAccess(courseId, access as MockCourseAccess)) {
      res.status(404).json({ error: `no such course: ${courseId}` })
      return
    }
    res.status(204).end()
  })

  app.post("/mooc-mock/set-ai-policy", json, (req, res) => {
    const { course_id: courseId, ai_policy: policy } = (req.body ?? {}) as {
      course_id?: unknown
      ai_policy?: unknown
    }
    const policies: unknown[] = [
      "not_set",
      "no_ai",
      "planning_only",
      "limited",
      "full_use",
      "required",
    ] satisfies NonNullable<Course["ai_policy"]>[]
    if (typeof courseId !== "string" || !policies.includes(policy)) {
      res.status(400).json({
        error: "course_id must be a string and ai_policy one of " + JSON.stringify(policies),
      })
      return
    }
    if (!controls.setAiPolicy(courseId, policy as NonNullable<Course["ai_policy"]>)) {
      res.status(404).json({ error: `no such course: ${courseId}` })
      return
    }
    res.status(204).end()
  })

  app.post("/mooc-mock/revoke-grant", (_req, res) => {
    controls.revokeGrant()
    res.status(204).end()
  })

  app.post("/mooc-mock/set-current-user", json, (req, res) => {
    const { id } = (req.body ?? {}) as { id?: unknown }
    if (typeof id !== "string") {
      res.status(400).json({ error: "id must be a string" })
      return
    }
    controls.setCurrentUser(id)
    res.status(204).end()
  })

  app.post("/mooc-mock/publish-exercise-update", json, (req, res) => {
    const { exercise_id: exerciseId } = (req.body ?? {}) as { exercise_id?: unknown }
    if (typeof exerciseId !== "string") {
      res.status(400).json({ error: "exercise_id must be a string" })
      return
    }
    if (!controls.publishExerciseUpdate(exerciseId)) {
      res.status(404).json({ error: `no such exercise: ${exerciseId}` })
      return
    }
    res.status(204).end()
  })

  app.post("/mooc-mock/set-exercise-removed", json, (req, res) => {
    const { exercise_id: exerciseId, removed } = (req.body ?? {}) as {
      exercise_id?: unknown
      removed?: unknown
    }
    if (typeof exerciseId !== "string" || typeof removed !== "boolean") {
      res.status(400).json({ error: "exercise_id must be a string and removed a boolean" })
      return
    }
    if (!controls.setExerciseRemoved(exerciseId, removed)) {
      res.status(404).json({ error: `no such exercise: ${exerciseId}` })
      return
    }
    res.status(204).end()
  })

  app.post("/mooc-mock/set-exercise-number", json, (req, res) => {
    const { exercise_id: exerciseId, number } = (req.body ?? {}) as {
      exercise_id?: unknown
      number?: unknown
    }
    if (
      typeof exerciseId !== "string" ||
      (number !== undefined && number !== null && typeof number !== "number")
    ) {
      res.status(400).json({ error: "exercise_id must be a string and number a number or null" })
      return
    }
    if (!controls.setExerciseNumber(exerciseId, number)) {
      res.status(404).json({ error: `no such exercise: ${exerciseId}` })
      return
    }
    res.status(204).end()
  })

  app.post("/mooc-mock/set-exercise-chapter", json, (req, res) => {
    const { exercise_id: exerciseId, chapter } = (req.body ?? {}) as {
      exercise_id?: unknown
      chapter?: Partial<MockChapter> | null
    }
    if (
      typeof exerciseId !== "string" ||
      (chapter !== null &&
        (typeof chapter?.id !== "string" ||
          typeof chapter.name !== "string" ||
          typeof chapter.chapter_number !== "number"))
    ) {
      res.status(400).json({
        error: "exercise_id must be a string and chapter null or {id, name, chapter_number, …}",
      })
      return
    }
    const set = chapter
      ? {
          unserved_exercise_count: chapter.unserved_exercise_count ?? null,
          id: chapter.id,
          name: chapter.name,
          chapter_number: chapter.chapter_number,
          deadline: chapter.deadline ?? null,
          opens_at: chapter.opens_at ?? null,
          locking_status: chapter.locking_status ?? null,
          lock: chapter.lock ?? null,
        }
      : undefined
    if (!controls.setExerciseChapter(exerciseId, set as MockChapter | undefined)) {
      res.status(404).json({ error: `no such exercise: ${exerciseId}` })
      return
    }
    res.status(204).end()
  })

  app.post("/mooc-mock/set-exercise-review-progress", json, (req, res) => {
    const { exercise_id: exerciseId, progress } = (req.body ?? {}) as {
      exercise_id?: unknown
      progress?: MockReviewProgress | null
    }
    if (typeof exerciseId !== "string" || progress === undefined) {
      res.status(400).json({ error: "exercise_id must be a string and progress an object or null" })
      return
    }
    if (!controls.setExerciseReviewProgress(exerciseId, progress ?? undefined)) {
      res.status(404).json({ error: `no such exercise: ${exerciseId}` })
      return
    }
    res.status(204).end()
  })

  app.post("/mooc-mock/set-connections-dropped", json, (req, res) => {
    const { dropped } = (req.body ?? {}) as { dropped?: unknown }
    if (typeof dropped !== "boolean") {
      res.status(400).json({ error: "dropped must be a boolean" })
      return
    }
    controls.setConnectionsDropped(dropped)
    res.status(204).end()
  })

  app.post("/mooc-mock/set-grading-outcome", json, (req, res) => {
    const { exercise_id: exerciseId, outcome } = (req.body ?? {}) as {
      exercise_id?: unknown
      outcome?: unknown
    }
    const outcomes: unknown[] = [...Object.keys(GRADING_OUTCOMES), null]
    if (typeof exerciseId !== "string" || !outcomes.includes(outcome)) {
      res.status(400).json({
        error: "exercise_id must be a string and outcome one of " + JSON.stringify(outcomes),
      })
      return
    }
    if (!controls.setGradingOutcome(exerciseId, (outcome as GradingOutcome | null) ?? undefined)) {
      res.status(404).json({ error: `no such exercise: ${exerciseId}` })
      return
    }
    res.status(204).end()
  })

  app.post("/mooc-mock/set-exam-ended", json, (req, res) => {
    const { exam_id: examId, ended } = (req.body ?? {}) as { exam_id?: unknown; ended?: unknown }
    if (typeof examId !== "string" || typeof ended !== "boolean") {
      res.status(400).json({ error: "exam_id must be a string and ended a boolean" })
      return
    }
    if (!controls.setExamEnded(examId, ended)) {
      res.status(404).json({ error: `no such exam: ${examId}` })
      return
    }
    res.status(204).end()
  })

  app.post("/mooc-mock/set-model-solution-revealed", json, (req, res) => {
    const { course_id: courseId, revealed } = (req.body ?? {}) as {
      course_id?: unknown
      revealed?: unknown
    }
    if (typeof courseId !== "string" || typeof revealed !== "boolean") {
      res.status(400).json({ error: "course_id must be a string and revealed a boolean" })
      return
    }
    if (!controls.setModelSolutionRevealed(courseId, revealed)) {
      res.status(404).json({ error: `no such course: ${courseId}` })
      return
    }
    res.status(204).end()
  })

  app.post("/mooc-mock/set-course-fields", json, (req, res) => {
    const { course_id: courseId, fields } = (req.body ?? {}) as {
      course_id?: unknown
      fields?: MockCourseFields
    }
    if (typeof courseId !== "string" || typeof fields !== "object" || fields === null) {
      res.status(400).json({ error: "course_id must be a string and fields an object" })
      return
    }
    if (!controls.setCourseFields(courseId, fields)) {
      res.status(404).json({ error: `no such course: ${courseId}` })
      return
    }
    res.status(204).end()
  })

  app.post("/mooc-mock/set-exercise-review", json, (req, res) => {
    const { exercise_id: exerciseId, review } = (req.body ?? {}) as {
      exercise_id?: unknown
      review?: unknown
    }
    const reviews: unknown[] = ["awaits_chapter_lock", "awaits_teacher", "locked", null]
    if (typeof exerciseId !== "string" || !reviews.includes(review)) {
      res.status(400).json({
        error: "exercise_id must be a string and review one of " + JSON.stringify(reviews),
      })
      return
    }
    if (!controls.setExerciseReview(exerciseId, (review as MockReview | null) ?? undefined)) {
      res.status(404).json({ error: `no such exercise: ${exerciseId}` })
      return
    }
    res.status(204).end()
  })

  // Spec-exempt reaper simulation: the next upload is reaped, so the submit that follows
  // sees `upload_expired`.
  app.post("/mooc-mock/expire-next-upload", (_req, res) => {
    controls.expireNextUpload()
    res.status(204).end()
  })

  app.post("/mooc-mock/arm-next-answer-challenge", json, (req, res) => {
    const armed = (req.body ?? {}) as ArmedAnswerChallenge
    if (
      ![undefined, "none", "mild", "strong"].includes(armed.slowdown) ||
      ![undefined, "user", "surge"].includes(armed.reason) ||
      !isOptionalNumber(armed.expiresInSeconds) ||
      !isOptionalNumber(armed.work)
    ) {
      res.status(400).json({
        error:
          "slowdown must be none, mild or strong, reason user or surge, expiresInSeconds and work numbers",
      })
      return
    }
    controls.armNextAnswerChallenge(armed)
    res.status(204).end()
  })

  app.post("/mooc-mock/arm-next-stale-answer-proof", (_req, res) => {
    controls.armNextStaleAnswerProof()
    res.status(204).end()
  })

  app.get("/mooc-mock/answer-proof-state", (_req, res) => {
    res.json(controls.answerProofState())
  })

  // Spec-exempt fault injection for out-of-process consumers, which otherwise can reach no
  // error the fixtures do not produce -- a 5xx above all, which the client's retry and
  // error-reporting paths exist for.
  app.post("/mooc-mock/fail-next-archive", json, (req, res) => {
    const { delayMs } = (req.body ?? {}) as { delayMs?: unknown }
    if (delayMs !== undefined && typeof delayMs !== "number") {
      res.status(400).json({ error: "delayMs must be a number" })
      return
    }
    controls.failNextArchive(delayMs)
    res.status(204).end()
  })

  app.post("/mooc-mock/delay-next-archive", json, (req, res) => {
    const { delayMs } = (req.body ?? {}) as { delayMs?: unknown }
    if (typeof delayMs !== "number") {
      res.status(400).json({ error: "delayMs must be a number" })
      return
    }
    controls.delayNextArchive(delayMs)
    res.status(204).end()
  })

  app.post("/mooc-mock/fail-next", json, (req, res) => {
    const { operationId, status } = (req.body ?? {}) as {
      operationId?: unknown
      status?: unknown
    }
    if (typeof operationId !== "string" || typeof status !== "number") {
      res.status(400).json({ error: "operationId must be a string and status a number" })
      return
    }
    const rejected = controls.failNext(operationId, status)
    if (rejected === "unknown-operation") {
      res.status(404).json({ error: `no such client operation: ${operationId}` })
      return
    }
    if (rejected === "unsupported-status") {
      res.status(400).json({
        error: `no host error answers with ${status}; injectable: ${Object.keys(FAULT_ERRORS).join(", ")}`,
      })
      return
    }
    res.status(204).end()
  })

  // Spec-exempt token invalidation: expires the named access token (or every live one), so
  // the next resource call 401s while the client still believes its token is good -- the only
  // way to reach the reactive refresh-and-retry path from outside this process.
  app.post("/mooc-mock/expire-access-token", json, (req, res) => {
    const accessToken = (req.body as { access_token?: unknown })?.access_token
    if (accessToken !== undefined && typeof accessToken !== "string") {
      res.status(400).json({ error: "access_token must be a string" })
      return
    }
    if (!expireMoocAccessToken(state.oauth, accessToken)) {
      res.status(404).json({ error: `no such access token: ${accessToken}` })
      return
    }
    res.status(204).end()
  })

  const moocRouter = express.Router()

  // Parses its own JSON bodies rather than assuming a host-app parser: `handle` forwards
  // req.body to openapi-backend, which validates the submit body.
  moocRouter.use(json)

  const requireAuth = options.requireAuth ?? true

  // Runs before the spec router (as UserFromOAuthToken runs before the actix handler), so its
  // 401/403 bodies are the raw sp331 envelope, not the spec router's ApiErrorResponse.
  if (requireAuth) {
    moocRouter.use((req: Request, res: Response, next) => {
      const header = req.headers.authorization
      const token =
        typeof header === "string" && header.startsWith("Bearer ")
          ? header.slice("Bearer ".length)
          : undefined
      if (!token) {
        send(res, apiError("unauthorized", "Missing bearer token"))
        return
      }
      const scopes = scopesForBearer(state.oauth, token)
      if (!scopes) {
        send(res, apiError("unauthorized", "The access token is missing, invalid, or expired."))
        return
      }
      if (!scopes.includes(EXERCISE_SERVICES_SCOPE)) {
        send(
          res,
          apiError(
            "insufficient_scope",
            "The access token does not grant the required exercise-services scope.",
          ),
        )
        return
      }
      state.lastAuthorization = header
      state.lastClientVersion = req.headers[CLIENT_VERSION_HEADER] as string | undefined
      state.authenticatedRequestCount += 1
      next()
    })
  }

  const handle = (req: Request, res: Response): void => {
    const contentType = req.headers["content-type"] ?? ""
    const isMultipart = contentType.startsWith("multipart/")
    void api.handleRequest(
      {
        method: req.method,
        // full path incl. the mount, so it matches the spec paths
        path: req.originalUrl.split("?")[0] ?? req.path,
        query: req.query as Record<string, string>,
        // The multipart requestBody is an opaque string in the spec and openapi-backend cannot
        // parse binary multipart, so feed it a non-empty placeholder (satisfying `type: string`
        // + `required`); handlers read the real parts off req (req.body.submission / req.files).
        body: isMultipart ? "multipart-form-data" : req.body,
        headers: req.headers as Record<string, string>,
      },
      req,
      res,
    )
  }

  // Multipart upload: parsed before openapi-backend, which validates but cannot parse binary
  // bodies. Field names are client-chosen UUIDs, so `any()` is the only accepting shape.
  moocRouter.post("/exercises/:id/files", upload.any(), handle)
  moocRouter.use(handle)

  // Multer rejects an over-size or over-count part before the handler; answer as the host does.
  moocRouter.use((err: unknown, _req: Request, res: Response, next: NextFunction) => {
    if (err instanceof multer.MulterError) {
      send(
        res,
        apiError(
          "validation_error",
          MULTER_ERROR_MESSAGES[err.code] ?? `Failed to read multipart field: ${err.code}`,
        ),
      )
      return
    }
    next(err)
  })

  app.use("/api/v0/exercise-services/client", moocRouter)

  // Device-flow OAuth endpoints, deliberately not spec-validated (not part of the client spec).
  registerMoocOAuthRoutes(app, state.oauth, () => state.baseUrl)

  return controls
}

/** The mock mounted on `app`, for a test that drives its state directly. */
export const moocMockOf = (app: Express): MoocMockControls =>
  app.locals.moocMock as MoocMockControls

/**
 * Builds a standalone Express app hosting only the mooc mock (used by tests). Unless `baseUrl`
 * names one, the app rebases its mock onto the address it binds, so a suite listening on port 0
 * gets URLs it can follow.
 */
export const createMoocApp = (options: CreateMoocApiOptions = {}): Express => {
  const app = express()
  const mock = registerMoocRoutes(app, options)
  if (options.baseUrl !== undefined) {
    return app
  }
  type Listen = Express["listen"]
  const bind = app.listen.bind(app) as Listen
  app.listen = ((...args: Parameters<Listen>) => {
    const server = bind(...args)
    // Prepended so the base URL is right before the caller's listening callback drives the mock.
    server.prependListener("listening", () => {
      const address = server.address()
      if (address !== null && typeof address !== "string") {
        mock.rebase(`http://localhost:${address.port}`)
      }
    })
    return server
  }) as Listen
  return app
}
