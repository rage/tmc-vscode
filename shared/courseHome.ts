import { z } from "zod"

import type { BackendKind } from "./enum"
import { ExerciseIdentifierSchema } from "./enum"
import { CourseAiPolicy } from "./generated/langs"

/** What every surface says of a session that expired or was revoked. */
export const LOGGED_OUT_MESSAGE = "You were logged out. Log in again."

/** What every surface says when the user is not logged in, including after logging out. */
export const NOT_LOGGED_IN_MESSAGE =
  "Log in with your MOOC.fi account to download and submit exercises."

/** What every surface says while the login check has not answered yet. */
export const CHECKING_LOGIN_MESSAGE = "Checking your MOOC.fi login…"

/** What shows while the login check keeps failing for want of a connection, and is retried. */
export const LOGIN_CHECK_RETRYING_MESSAGE =
  "Could not reach MOOC.fi to check your login. Trying again…"

const BackendKindSchema = z.enum(["tmc", "mooc"]) satisfies z.ZodType<BackendKind>

/** A deadline as words, formatted on the host in English. */
const DeadlineTextSchema = z.object({
  /** ISO timestamp, for `<time datetime>`. */
  at: z.string(),
  /** E.g. "Oct 2, 2026, 3:00 PM GMT+3". */
  absolute: z.string(),
  /** E.g. "in 3 days" or "2 hours ago"; null further than a week off. */
  relative: z.string().nullable(),
  /** `relative`, or else the date alone, e.g. "Oct 2, 2026": for where space is short. */
  brief: z.string(),
})

export type DeadlineText = z.infer<typeof DeadlineTextSchema>

const ExerciseStatusSchema = z.enum([
  "browserOnly",
  "closed",
  "downloading",
  "downloadFailed",
  "expired",
  "missing",
  "new",
  "opened",
  "removed",
])

/** One exercise of a course, as the sidebar is built from it. */
export const CourseHomeExerciseSchema = z.object({
  id: ExerciseIdentifierSchema,
  name: z.string(),
  status: ExerciseStatusSchema,
  passed: z.boolean(),
  isOutOfTries: z.boolean(),
  /** Absent when tries are unlimited. */
  triesLeft: z.number().optional(),
  /** Why the backend would refuse a submission now: a few words, a sentence and its codicon. */
  submitRefusal: z.object({ label: z.string(), sentence: z.string(), icon: z.string() }).optional(),
  awardedPoints: z.number(),
  availablePoints: z.number(),
  /**
   * What a teacher's review waits for: a few words, a sentence and its codicon. `awardedPoints`
   * is 0 until the review unless points were given before it.
   */
  pendingReview: z.object({ label: z.string(), sentence: z.string(), icon: z.string() }).optional(),
  /** The deadline the exercise is judged by; a binding soft one sets `isSoftDeadline`. */
  deadline: DeadlineTextSchema.optional(),
  isSoftDeadline: z.boolean(),
  isUpdateable: z.boolean(),
  /** The course material page the exercise is on. */
  materialUrl: z.string().optional(),
  /** The page that shows the exercise's model solution, once its backend shows one. */
  solutionUrl: z.string().optional(),
  /** The exercise's instructions, one paragraph per entry. */
  instructions: z.array(z.string()).optional(),
  /** Where the answer is in a peer, self or teacher review, as a sentence. */
  reviewNote: z.string().optional(),
  /** A teacher's review of the answer, as a sentence, and the teacher's own words. */
  teacherReview: z
    .object({ sentence: z.string(), justification: z.string().nullable() })
    .optional(),
})

export type CourseHomeExercise = z.infer<typeof CourseHomeExerciseSchema>

export const CourseHomePartSchema = z.object({
  /** Unique among the course's parts. */
  key: z.string(),
  name: z.string(),
  isDefaultOpen: z.boolean(),
  /** Why the part's exercises cannot be submitted, as a sentence, and the reason's codicon. */
  locked: z.object({ reason: z.string(), icon: z.string() }).optional(),
  exercises: z.array(CourseHomeExerciseSchema),
  /** The browser exercises left out of `exercises`, and the course page they are done on. */
  browserExercises: z.object({ count: z.number(), url: z.string().optional() }).optional(),
})

export type CourseHomePart = z.infer<typeof CourseHomePartSchema>

/**
 * What the host knows of one course beyond its parts' rows: its run, notices and the exercise
 * to continue with. The sidebar's state is built from it.
 */
export const CourseHomeViewSchema = z.object({
  backend: BackendKindSchema,
  title: z.string(),
  /** The tmc organization slug or the mooc organization name. */
  organization: z.string(),
  /** The language of the course's own texts, such as "fi-FI"; absent when unknown. */
  languageCode: z.string().optional(),
  /** When the course ended, as a sentence; absent while it runs. */
  endedNote: z.string().optional(),
  /** The course continues in another one the student can add. */
  successor: z.object({ courseId: z.string() }).optional(),
  /** The student teaches or assists on the course; absent means no. */
  isStaff: z.boolean().optional(),
  description: z.string().nullable(),
  materialUrl: z.string().nullable(),
  awardedPoints: z.number(),
  availablePoints: z.number(),
  nextDeadline: DeadlineTextSchema.optional(),
  /** Any exercise is judged by a soft deadline, whose penalty the page then explains. */
  hasSoftDeadlines: z.boolean(),
  isExamMode: z.boolean(),
  isDisabled: z.boolean(),
  /** courses.mooc.fi last refused the student as not enrolled on the course. */
  isNotEnrolled: z.boolean(),
  /** Why the backend last refused the course itself; null while it serves it. */
  accessLoss: z.enum(["forbidden", "notFound"]).nullable(),
  /** The backend did not answer the last refresh, so deadlines and points may be stale. */
  isOffline: z.boolean(),
  /** courses.mooc.fi's AI-use policy and whether it allows AI; null on tmc.mooc.fi, which has none. */
  aiPolicy: z.object({ policy: CourseAiPolicy, isAiAllowed: z.boolean() }).nullable(),
  isLoggedIn: z.boolean(),
  /** The session ended without a logout; see `AuthState.isSessionExpired`. */
  isSessionExpired: z.boolean(),
  /** This window is the course's workspace. */
  isWorkspaceOpen: z.boolean(),
  /** This window is the course's workspace and in Restricted Mode. */
  isRestricted: z.boolean(),
  /**
   * The exercise to go on with: the first, in course order, still left to do among those on
   * disk, else among all.
   */
  nextExercise: z
    .object({ id: ExerciseIdentifierSchema, name: z.string(), isOnDisk: z.boolean() })
    .optional(),
  /**
   * The course has exercises, and every one is passed or refused submissions, so nothing is left
   * to do until that changes.
   */
  isAllDone: z.boolean(),
  /**
   * Open Next Exercise found none after the course's last exercise, so {@link nextExercise} lies
   * behind the student; set until they open an exercise of the course or dismiss the notice.
   */
  hasReachedLastExercise: z.boolean(),
  /** Announced as new and not dismissed; downloadable ones only. */
  newExercises: z.array(z.object({ id: ExerciseIdentifierSchema, name: z.string() })),
  /** Exercises on disk whose template changed on the backend. */
  updates: z.array(z.object({ id: ExerciseIdentifierSchema, name: z.string() })),
  /** Exercises among {@link updates} whose last update failed, each with why, as a sentence. */
  failedUpdates: z.array(
    z.object({ id: ExerciseIdentifierSchema, name: z.string(), reason: z.string() }),
  ),
  /** How a refresh found the course's AI policy changed, until the student dismisses it. */
  aiPolicyChange: z.string().nullable(),
  /** Exercises the last automatic update replaced, until the student dismisses the notice. */
  recentlyUpdated: z.array(z.string()),
  /** VS Code extensions the course's exercises on disk need to run and debug, not installed. */
  missingLanguageExtensions: z.array(
    z.object({ extensionId: z.string(), installSentence: z.string() }),
  ),
  parts: z.array(CourseHomePartSchema),
})

export type CourseHomeView = z.infer<typeof CourseHomeViewSchema>

/** What the sidebar can do to the whole course. */
export const CourseHomeActionSchema = z.enum([
  "downloadAllExercises",
  "downloadNewExercises",
  "dismissNewExercises",
  "updateExercises",
  "dismissRecentUpdates",
  "dismissAiPolicyChange",
  "dismissLastExerciseReached",
  "closeCompletedExercises",
  "openCourseWorkspace",
  "switchCourseWorkspace",
  "revealInCoursesView",
  "findCourseOnline",
  "removeCourse",
  "addSuccessorCourse",
])

export type CourseHomeAction = z.infer<typeof CourseHomeActionSchema>

/** What can be done to one of a course's exercises, as `runExerciseAction` runs it. */
export const CourseHomeExerciseActionSchema = z.enum([
  "open",
  "download",
  "reset",
  "downloadOldSubmission",
])

export type CourseHomeExerciseAction = z.infer<typeof CourseHomeExerciseActionSchema>
