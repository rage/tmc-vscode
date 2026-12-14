import { z } from "zod"

import type { CourseIdentifier, Enum, ExerciseIdentifier } from "./enum"
import { makeMoocKind, makeTmcKind, match, unwrap } from "./enum"
import type { PrecedingChapter } from "./generated/langs"
import {
  ChapterLock,
  ChapterLockingStatus,
  CourseAiPolicy,
  ExerciseNumbering,
  ReviewingStage,
  TeacherDecision,
} from "./generated/langs"

// The live course schemas. Storage v3 persists exactly these (see `data_v3.ts`), so a change
// here is a storage format change.

/**
 * Why a backend last refused a course itself: `forbidden` when the student may no longer see it
 * (hidden, closed or made private), `notFound` when it no longer exists there.
 */
const CourseAccessLossSchema = z.object({
  reason: z.enum(["forbidden", "notFound"]),
  /** ms timestamp of the last refresh that found it so; background refreshes retry it rarely. */
  checkedAt: z.number(),
})

export type CourseAccessLoss = z.infer<typeof CourseAccessLossSchema>

export const SharedTmcCourseExerciseSchema = z.object({
  id: z.number(),
  availablePoints: z.number(),
  awardedPoints: z.number(),
  /** The exercise slug. */
  name: z.string(),
  deadline: z.string().nullable(),
  passed: z.boolean(),
  /** The student has submitted it; absent means no. */
  attempted: z.boolean().optional(),
  softDeadline: z.string().nullable(),
})

export type SharedTmcCourseExercise = z.infer<typeof SharedTmcCourseExerciseSchema>

export const SharedTmcCourseDataSchema = z.object({
  id: z.number(),
  name: z.string(),
  title: z.string(),
  description: z.string(),
  organization: z.string(),
  exercises: z.array(SharedTmcCourseExerciseSchema),
  availablePoints: z.number(),
  awardedPoints: z.number(),
  /** The course hides submission results. */
  perhapsExamMode: z.boolean(),
  newExercises: z.array(z.number()),
  /** The new exercises a notification has offered; they are not offered again unprompted. */
  offeredNewExercises: z.array(z.number()).optional(),
  notifyAfter: z.number(),
  disabled: z.boolean(),
  materialUrl: z.string().nullable(),
  /** Absent while the backend serves the course. */
  accessLoss: CourseAccessLossSchema.optional(),
})

export type SharedTmcCourseData = z.infer<typeof SharedTmcCourseDataSchema>

/** A chapter of a mooc course, as its exercises are grouped by. */
const MoocExerciseChapterSchema = z.object({
  name: z.string(),
  /** The chapter's position in the course, from 1. */
  number: z.number(),
  /** How many of the chapter's exercises VS Code does not list; absent when the backend did not say. */
  unservedExerciseCount: z.number().optional(),
  /** The student's place in the course's chapter locking; absent when the course has none. */
  lockingStatus: ChapterLockingStatus.optional(),
  /**
   * Why the chapter takes no submissions from the student; absent when it does or the backend
   * did not say. An unknown stored reason is dropped rather than failing the exercise's record.
   */
  // oxlint-disable-next-line unicorn/prefer-top-level-await -- zod's catch, not a promise's
  lock: ChapterLock.optional().catch(undefined),
})

/** A chapter of a mooc course, as stored with each of its exercises. */
export type MoocExerciseChapter = z.infer<typeof MoocExerciseChapterSchema>

export const SharedMoocCourseExerciseSchema = z.object({
  id: z.string(),
  availablePoints: z.number(),
  awardedPoints: z.number(),
  /** The name the course author gave it; the CLI derives its folder on disk from it. */
  name: z.string(),
  deadline: z.string().nullable(),
  passed: z.boolean(),
  /** The student has submitted it; absent means no. */
  attempted: z.boolean().optional(),
  /** Below full points with the try limit used up, so the score is final; absent means no. */
  outOfTries: z.boolean().optional(),
  /** The submissions the exercise accepts; absent means unlimited. */
  maxTries: z.number().optional(),
  /** How many of `maxTries` are left; absent means unlimited. */
  triesLeft: z.number().optional(),
  /**
   * What the exercise's points wait for when a teacher reviews answers before awarding them;
   * `awardedPoints` stays 0 until then. Absent when no review is pending.
   */
  pendingReview: z.enum(["awaits_chapter_lock", "awaits_teacher", "unrecognized"]).optional(),
  /** courses.mooc.fi takes no more submissions of it from the student; absent means no. */
  exerciseLocked: z.boolean().optional(),
  /** The chapter the course material puts the exercise in; absent outside any chapter. */
  chapter: MoocExerciseChapterSchema.optional(),
  /** The course material page the exercise is on; absent when the backend sent none. */
  pageUrl: z.string().optional(),
  /**
   * Answered on the course page only, as tmc-langs will not download it (a browser exercise, or
   * one with several editor tasks); absent means no.
   */
  browserOnly: z.boolean().optional(),
  /**
   * `browserOnly`, but its one task is a browser task, which `testMyCode.showBrowserExercises`
   * lets VS Code work on; absent means no.
   */
  isBrowserTask: z.boolean().optional(),
  /** The exercise's instructions as plain text paragraphs; absent when it has none. */
  instructions: z.array(z.string()).optional(),
  /** courses.mooc.fi reveals the model solution to the student now; absent means no. */
  hasModelSolution: z.boolean().optional(),
  /** The number the course material gives the exercise; absent when the course numbers none. */
  exerciseNumber: z.number().optional(),
  /**
   * Where the student's answer is in a peer, self or teacher review; absent outside one. An
   * unknown stored stage is dropped rather than failing the exercise's whole record.
   */
  // oxlint-disable-next-line unicorn/prefer-top-level-await -- zod's catch, not a promise's
  reviewingStage: ReviewingStage.optional().catch(undefined),
  /** A teacher's grading of the student's answer; absent when there is none. */
  // oxlint-disable-next-line unicorn/prefer-top-level-await -- zod's catch, not a promise's
  teacherReview: z
    .object({
      decision: TeacherDecision,
      justification: z.string().nullable(),
      scoreGiven: z.number(),
      createdAt: z.string(),
    })
    .optional()
    .catch(undefined),
})

export type SharedMoocCourseExercise = z.infer<typeof SharedMoocCourseExerciseSchema>

/**
 * A chapter that has not opened yet. Its exercises are hidden until it opens, but they are
 * neither removed nor new: their files stay on disk and their points count.
 */
const MoocClosedChapterSchema = z.object({
  name: z.string(),
  number: z.number(),
  /** ISO timestamp. */
  opensAt: z.string(),
  /**
   * As last stored while the chapter was open, with the points the backend reports now. One
   * never seen open has an empty `name`.
   */
  exercises: z.array(SharedMoocCourseExerciseSchema),
})

export type MoocClosedChapter = z.infer<typeof MoocClosedChapterSchema>

export const SharedMoocCourseDataSchema = z.object({
  /** The courses.mooc.fi course id, which is the course's only client-side key. */
  id: z.string(),
  /** The course slug. */
  name: z.string(),
  title: z.string(),
  description: z.string().nullable(),
  organization: z.string(),
  /** The teacher's AI-use policy as courses.mooc.fi sends it; see `isAiAllowed`. */
  aiPolicy: CourseAiPolicy.default("not_set"),
  /** How the course material numbers exercises; absent, like an unknown mode, means `off`. */
  exerciseNumbering: ExerciseNumbering.optional(),
  exercises: z.array(SharedMoocCourseExerciseSchema),
  availablePoints: z.number(),
  awardedPoints: z.number(),
  newExercises: z.array(z.string()),
  /** The new exercises a notification has offered; they are not offered again unprompted. */
  offeredNewExercises: z.array(z.string()).optional(),
  notifyAfter: z.number(),
  /** courses.mooc.fi last refused the student as not enrolled on the course; absent means no. */
  notEnrolled: z.boolean().optional(),
  /** Absent while the backend serves the course. */
  accessLoss: CourseAccessLossSchema.optional(),
  /** Absent means none. */
  closedChapters: z.array(MoocClosedChapterSchema).optional(),
  /** The course's front page on courses.mooc.fi; absent from a backend that predates it. */
  url: z.string().optional(),
  /** The course's language, such as "fi-FI"; absent when unknown. */
  languageCode: z.string().optional(),
  /** Shared by the course's versions in other languages; absent when unknown. */
  languageGroupId: z.string().optional(),
  /** ISO timestamp of when the course ended; absent while it runs. */
  closedAt: z.string().optional(),
  /** The course that continues this one, such as its next run; absent when none. */
  successorCourseId: z.string().optional(),
  /** The student teaches or assists on the course; absent means no. */
  isStaff: z.boolean().optional(),
  /** Set when the stored course is an exam: when its answers close, as an ISO timestamp. */
  examAnswerableUntil: z.string().optional(),
})

export type SharedMoocCourseData = z.infer<typeof SharedMoocCourseDataSchema>

export type LocalCourseExercise = Enum<SharedTmcCourseExercise, SharedMoocCourseExercise>

/**
 * Whether an exercise's soft deadline is the one it is judged by: the exercise has both
 * deadlines and the soft one comes first. Takes the ISO timestamps a stored exercise holds.
 */
export function isSoftDeadlineBinding({
  softDeadline,
  deadline,
}: {
  softDeadline?: string | null
  deadline: string | null
}): boolean {
  return !!softDeadline && deadline !== null && Date.parse(softDeadline) < Date.parse(deadline)
}

/** What missing a binding soft deadline costs, as one sentence for the student. */
export const SOFT_DEADLINE_PENALTY =
  "An exercise submitted after its soft deadline still counts, but awards only 75% of its points."

/**
 * Why the backend would refuse a submission of an exercise, as far as its stored data tells:
 * its chapter is locked (`chapterNotUnlockedYet`, `chapterCompletedAndLocked`) or has not
 * opened yet (`chapterNotOpenYet`, which only the course's closed chapters tell), the exercise
 * itself is locked for review, its hard deadline has passed, or its tries are used up; or the
 * student is not enrolled on its course, or the backend no longer serves the course at all.
 * `browserOnly` is tmc-langs' refusal, not the backend's: the exercise is answered on the course
 * page.
 */
export type SubmitRefusal =
  | "browserOnly"
  | "chapterNotUnlockedYet"
  | "chapterCompletedAndLocked"
  | "chapterNotOpenYet"
  | "exerciseLocked"
  | "deadlinePassed"
  | "outOfTries"
  | "notEnrolled"
  | "courseForbidden"
  | "courseNotFound"

/**
 * The refusal every surface names when several apply: the first of them here. Course-wide
 * reasons come first, then the exercise's lasting ones, then the chapter's, which pass by
 * themselves, so a student out of tries is never told to complete earlier chapters first.
 */
export const SUBMIT_REFUSAL_PRIORITY = [
  "courseNotFound",
  "courseForbidden",
  "notEnrolled",
  "browserOnly",
  "exerciseLocked",
  "deadlinePassed",
  "outOfTries",
  "chapterCompletedAndLocked",
  "chapterNotOpenYet",
  "chapterNotUnlockedYet",
] as const satisfies readonly SubmitRefusal[]

/**
 * Why the backend would refuse a submission of `exercise` at `now`, by
 * {@link SUBMIT_REFUSAL_PRIORITY}; `undefined` if it would not.
 *
 * @param course The exercise's course, for its enrollment, access and closed chapters:
 * `notEnrolled`, `courseForbidden`, `courseNotFound` and `chapterNotOpenYet` only come from it. A
 * submit itself leaves those to the backend, as they may have changed since the course was last
 * refreshed.
 */
export function submitRefusalOf(
  exercise: LocalCourseExercise,
  now: Date,
  course?: Readonly<LocalCourseData>,
): SubmitRefusal | undefined {
  const applies = new Set<SubmitRefusal>()
  switch (course && LocalCourseData.getAccessLoss(course)) {
    case "forbidden":
      applies.add("courseForbidden")
      break
    case "notFound":
      applies.add("courseNotFound")
      break
  }
  if (course?.kind === "mooc" && course.data.notEnrolled === true) {
    applies.add("notEnrolled")
  }
  if (course && LocalCourseData.getClosedChapterOf(course, LocalCourseExercise.getId(exercise))) {
    applies.add("chapterNotOpenYet")
  }
  if (exercise.kind === "mooc") {
    switch (exercise.data.chapter?.lockingStatus) {
      case "NotUnlockedYet":
        applies.add("chapterNotUnlockedYet")
        break
      case "CompletedAndLocked":
        applies.add("chapterCompletedAndLocked")
        break
    }
    if (exercise.data.browserOnly) {
      applies.add("browserOnly")
    }
    if (exercise.data.exerciseLocked) {
      applies.add("exerciseLocked")
    }
    if (exercise.data.outOfTries || exercise.data.triesLeft === 0) {
      applies.add("outOfTries")
    }
  }
  const { deadline } = exercise.data
  if (deadline !== null && Date.parse(deadline) <= now.getTime()) {
    applies.add("deadlinePassed")
  }
  return SUBMIT_REFUSAL_PRIORITY.find((refusal) => applies.has(refusal))
}

/** Whether the student has not unlocked the chapter yet; its exercises stay off disk until then. */
export function isChapterAwaitingUnlock(
  chapter: Pick<MoocExerciseChapter, "lockingStatus" | "lock"> | undefined,
): boolean {
  if (chapter?.lockingStatus !== undefined) {
    return chapter.lockingStatus === "NotUnlockedYet"
  }
  return (
    chapter?.lock?.reason === "requires_points" ||
    chapter?.lock?.reason === "requires_previous_completed"
  )
}

/** Whether `exercise` is in a chapter the student has not unlocked yet. */
export function isExerciseAwaitingUnlock(exercise: LocalCourseExercise): boolean {
  return exercise.kind === "mooc" && isChapterAwaitingUnlock(exercise.data.chapter)
}

/** A few words for a row that cannot be submitted, e.g. "deadline passed". */
export const SUBMIT_REFUSAL_LABELS: Record<SubmitRefusal, string> = {
  browserOnly: "done on the course page",
  chapterNotUnlockedYet: "complete earlier chapters first",
  chapterCompletedAndLocked: "chapter locked",
  chapterNotOpenYet: "chapter not open yet",
  exerciseLocked: "locked by the teacher",
  deadlinePassed: "deadline passed",
  outOfTries: "no tries left",
  notEnrolled: "not enrolled",
  courseForbidden: "no access",
  courseNotFound: "course removed",
}

/**
 * A few words for a row that cannot be submitted: {@link SUBMIT_REFUSAL_LABELS}, except that a
 * chapter refusal gives its chapter's `lock` when known.
 */
export function submitRefusalLabel(
  refusal: SubmitRefusal,
  exerciseChapter?: Pick<MoocExerciseChapter, "lock">,
): string {
  const lockLabel =
    isChapterLockRefusal(refusal) && exerciseChapter?.lock && chapterLockText(exerciseChapter.lock)
  return lockLabel ? lockLabel.label : SUBMIT_REFUSAL_LABELS[refusal]
}

/** The codicon of each refusal, so one icon means one reason wherever a refusal is drawn. */
export const SUBMIT_REFUSAL_ICONS: Record<SubmitRefusal, string> = {
  browserOnly: "globe",
  chapterNotUnlockedYet: "list-ordered",
  chapterCompletedAndLocked: "lock",
  chapterNotOpenYet: "calendar",
  exerciseLocked: "lock",
  deadlinePassed: "watch",
  outOfTries: "circle-slash",
  notEnrolled: "person",
  courseForbidden: "eye-closed",
  courseNotFound: "trash",
}

/** {@link SUBMIT_REFUSAL_ICONS}, except that a chapter refusal follows its chapter's `lock`. */
export function submitRefusalIcon(
  refusal: SubmitRefusal,
  exerciseChapter?: Pick<MoocExerciseChapter, "lock">,
): string {
  const lockText =
    isChapterLockRefusal(refusal) && exerciseChapter?.lock && chapterLockText(exerciseChapter.lock)
  return lockText ? lockText.icon : SUBMIT_REFUSAL_ICONS[refusal]
}

/**
 * Why `exerciseName` cannot be submitted, as a sentence for the student.
 *
 * @param exerciseChapter The exercise's chapter, which the chapter refusals name when known, and
 *   whose `lock` they give the reason of.
 */
export function submitRefusalSentence(
  refusal: SubmitRefusal,
  exerciseName: string,
  exerciseChapter?: Pick<MoocExerciseChapter, "name" | "lock">,
): string {
  const chapterName = exerciseChapter?.name
  const chapter = chapterName === undefined ? "its chapter" : `the chapter "${chapterName}"`
  if (isChapterLockRefusal(refusal)) {
    const reason =
      exerciseChapter?.lock && chapterLockRefusal(exerciseChapter.lock, exerciseName, chapter)
    if (reason) {
      return reason
    }
  }
  switch (refusal) {
    case "browserOnly":
      return `${exerciseName} is done on the course page, not in VS Code.`
    case "chapterNotUnlockedYet":
      return `Finish the chapters before ${chapter} to submit ${exerciseName}.`
    case "chapterCompletedAndLocked":
      return chapterName === undefined
        ? `The chapter of ${exerciseName} is locked, so it can no longer be submitted.`
        : `The chapter "${chapterName}" is locked, so ${exerciseName} can no longer be submitted.`
    case "chapterNotOpenYet":
      return `${exerciseName} can be submitted once ${chapter} opens.`
    case "exerciseLocked":
      return `The teacher has locked ${exerciseName}, so it can no longer be submitted.`
    case "deadlinePassed":
      return `The deadline of ${exerciseName} has passed, so it can no longer be submitted.`
    case "outOfTries":
      return `You have no tries left on ${exerciseName}, so it can no longer be submitted.`
    case "notEnrolled":
      return `You are not enrolled on this course. Enroll again to submit ${exerciseName}.`
    case "courseForbidden":
      return `You no longer have access to this course, so ${exerciseName} cannot be submitted.`
    case "courseNotFound":
      return `This course no longer exists, so ${exerciseName} cannot be submitted.`
  }
}

/**
 * Why a chapter takes no submissions, as words for the student; `undefined` for a reason this
 * version does not know, which the caller words by the chapter's `lockingStatus` instead.
 *
 * @returns `label`, a few words for a row, e.g. "needs 10 points in chapter 2", `sentence`, e.g.
 *   "Opens when you have 10 points in chapter 2 (Loops). You have 3.", and the reason's codicon.
 */
export function chapterLockText(
  lock: ChapterLock,
): { label: string; sentence: string; icon: string } | undefined {
  const locked = SUBMIT_REFUSAL_ICONS.chapterCompletedAndLocked
  const opensLater = SUBMIT_REFUSAL_ICONS.chapterNotUnlockedYet
  switch (lock.reason) {
    case "closed_by_teacher":
      return { label: "closed by your teacher", sentence: "Closed by your teacher.", icon: locked }
    case "locked_by_student":
      return {
        label: "locked",
        sentence: "You have completed and locked this chapter.",
        icon: locked,
      }
    case "requires_previous_completed":
      return lock.chapter
        ? {
            label: `complete chapter ${lock.chapter.chapter_number} first`,
            sentence: `Opens when you complete ${chapterReference(lock.chapter)}.`,
            icon: opensLater,
          }
        : {
            label: "complete earlier chapters first",
            sentence: "Opens when you complete the earlier chapters.",
            icon: opensLater,
          }
    case "requires_points":
      return {
        icon: opensLater,
        label: `needs ${pointsOf(lock.points_required)} points in chapter ${lock.chapter.chapter_number}`,
        sentence:
          `Opens when you have ${pointsOf(lock.points_required)} points in ` +
          `${chapterReference(lock.chapter)}. You have ${pointsOf(lock.points_given)}.`,
      }
    case "unrecognized":
      return undefined
  }
}

/**
 * Why `exerciseName` cannot be submitted, by its chapter's `lock`; see {@link chapterLockText}.
 *
 * @param chapter The exercise's chapter as a sentence names it, e.g. `the chapter "Loops"`.
 */
function chapterLockRefusal(
  lock: ChapterLock,
  exerciseName: string,
  chapter: string,
): string | undefined {
  switch (lock.reason) {
    case "closed_by_teacher":
      return `Your teacher has closed ${chapter}, so ${exerciseName} can no longer be submitted.`
    case "locked_by_student":
      return `You have completed and locked ${chapter}, so ${exerciseName} can no longer be submitted.`
    case "requires_previous_completed":
      return lock.chapter
        ? `Complete ${chapterReference(lock.chapter)} to submit ${exerciseName}.`
        : `Complete the earlier chapters to submit ${exerciseName}.`
    case "requires_points":
      return (
        `Get ${pointsOf(lock.points_required)} points in ${chapterReference(lock.chapter)} to ` +
        `submit ${exerciseName}. You have ${pointsOf(lock.points_given)}.`
      )
    case "unrecognized":
      return undefined
  }
}

function isChapterLockRefusal(refusal: SubmitRefusal): boolean {
  return refusal === "chapterNotUnlockedYet" || refusal === "chapterCompletedAndLocked"
}

function chapterReference(chapter: PrecedingChapter): string {
  return `chapter ${chapter.chapter_number} (${chapter.name})`
}

/** Points from courses.mooc.fi, which counts them as 32-bit floats, to at most two decimals. */
export function pointsOf(points: number): string {
  return String(Math.round(points * 100) / 100)
}

/** What a teacher's review of an exercise waits for. */
export type PendingReview = NonNullable<SharedMoocCourseExercise["pendingReview"]>

/** A few words for a row whose answer waits for a teacher's review. */
export const PENDING_REVIEW_LABELS: Record<PendingReview, string> = {
  awaits_teacher: "waiting for teacher review",
  awaits_chapter_lock: "waiting for the chapter to be locked",
  unrecognized: "waiting for review",
}

/** The codicon of a row waiting for review, apart from {@link SUBMIT_REFUSAL_ICONS}. */
export const PENDING_REVIEW_ICONS: Record<PendingReview, string> = {
  awaits_teacher: "eye",
  awaits_chapter_lock: "milestone",
  unrecognized: "eye",
}

/**
 * Whether an exercise's points are held back for a pending teacher review. The backend holds them
 * at 0, but may also report a review on points already given, which stay shown.
 */
export function arePointsHeldForReview(
  pendingReview: SharedMoocCourseExercise["pendingReview"] | null,
  awardedPoints: number,
): boolean {
  return pendingReview !== undefined && pendingReview !== null && awardedPoints === 0
}

/**
 * What a pending teacher review means for the points, as a sentence for the student.
 *
 * @param awardedPoints The exercise's points now; see {@link arePointsHeldForReview}.
 */
export function pendingReviewSentence(pendingReview: PendingReview, awardedPoints: number): string {
  const startsOnLock = pendingReview === "awaits_chapter_lock"
  if (arePointsHeldForReview(pendingReview, awardedPoints)) {
    return startsOnLock
      ? "The points wait for a teacher's review, which starts once you complete and lock the chapter."
      : "The points wait for a teacher's review."
  }
  return startsOnLock
    ? "A teacher reviews this answer once you complete and lock the chapter, which can change the points."
    : "A teacher reviews this answer, which can change the points."
}

/** How many tries are left, e.g. "1 try left"; `undefined` when tries are unlimited. */
export function triesLeftText(triesLeft: number | undefined): string | undefined {
  if (triesLeft === undefined) {
    return undefined
  }
  if (triesLeft === 0) {
    return "no tries left"
  }
  return `${triesLeft} ${triesLeft === 1 ? "try" : "tries"} left`
}

/**
 * An exercise's name as the course material shows it: `3.4 Name` per chapter, `17 Name` course
 * wide, the bare name when the course numbers nothing or the exercise has no number. `off` and
 * any mode this version does not know show no number.
 *
 * @param chapterNumber Needed for `per_chapter` only.
 */
export function formatExerciseName(
  name: string,
  numbering: ExerciseNumbering,
  exerciseNumber: number | undefined,
  chapterNumber: number | undefined,
): string {
  if (exerciseNumber === undefined) {
    return name
  }
  switch (numbering) {
    case "per_chapter":
      return chapterNumber === undefined ? name : `${chapterNumber}.${exerciseNumber} ${name}`
    case "course_wide":
      return `${exerciseNumber} ${name}`
    case "off":
    case "unrecognized":
      return name
  }
}

export namespace LocalCourseExercise {
  export function getSlug(lce: LocalCourseExercise): string {
    return unwrap(lce).name
  }

  /**
   * The name every label and message shows for `lce` of `course`: {@link formatExerciseName} for a
   * mooc exercise, its name for a tmc one. A not yet opened chapter's number wins over the one
   * stored with the exercise.
   */
  export function getDisplayName(course: LocalCourseData, lce: LocalCourseExercise): string {
    if (lce.kind !== "mooc" || course.kind !== "mooc") {
      return getSlug(lce)
    }
    const closedChapter = LocalCourseData.getClosedChapterOf(
      course,
      makeMoocKind({ moocExerciseId: lce.data.id }),
    )
    return formatExerciseName(
      lce.data.name,
      course.data.exerciseNumbering ?? "off",
      lce.data.exerciseNumber,
      closedChapter?.number ?? lce.data.chapter?.number,
    )
  }

  export function getId(lce: LocalCourseExercise): ExerciseIdentifier {
    return match(
      lce,
      (tmc) => makeTmcKind({ tmcExerciseId: tmc.id }),
      (mooc) => makeMoocKind({ moocExerciseId: mooc.id }),
    )
  }

  /** The soft deadline as stored; mooc exercises have none. */
  export function getSoftDeadline(lce: LocalCourseExercise): string | null {
    return lce.kind === "tmc" ? lce.data.softDeadline : null
  }
}

export type LocalCourseData = Enum<SharedTmcCourseData, SharedMoocCourseData>

export namespace LocalCourseData {
  export function getCourseId(lcd: LocalCourseData): CourseIdentifier {
    return match(
      lcd,
      (tmc) => makeTmcKind({ courseId: tmc.id }),
      (mooc) => makeMoocKind({ moocCourseId: mooc.id }),
    )
  }

  /**
   * The course slug: the workspace folder name, the path segment and the key for
   * per-course settings. Use {@link getCourseTitle} for anything the user reads.
   */
  export function getCourseName(lcd: LocalCourseData): string {
    return unwrap(lcd).name
  }

  /** The course's human-readable name, for every label shown to the user. */
  export function getCourseTitle(lcd: LocalCourseData): string {
    return unwrap(lcd).title
  }

  /** Whether the backend has closed the course to downloads and submissions; never for mooc. */
  export function isDisabled(lcd: LocalCourseData): boolean {
    return lcd.kind === "tmc" && lcd.data.disabled
  }

  /** Whether courses.mooc.fi last refused the student as not enrolled; never for tmc. */
  export function isNotEnrolled(lcd: LocalCourseData): boolean {
    return lcd.kind === "mooc" && lcd.data.notEnrolled === true
  }

  /** Why the backend last refused the course itself; `undefined` while it serves it. */
  export function getAccessLoss(lcd: LocalCourseData): CourseAccessLoss["reason"] | undefined {
    return lcd.data.accessLoss?.reason
  }

  /** The course material's front page, if the backend names it. */
  export function getMaterialUrl(lcd: LocalCourseData): string | undefined {
    return match(
      lcd,
      (tmc) => tmc.materialUrl ?? undefined,
      (mooc) => {
        if (mooc.url) {
          return mooc.url
        }
        const pageUrl = mooc.exercises.find((exercise) => exercise.pageUrl)?.pageUrl
        return pageUrl === undefined ? undefined : moocCourseUrlOf(pageUrl)
      },
    )
  }

  /** Whether the course hides submission results, as an exam does; never for mooc. */
  export function isExamMode(lcd: LocalCourseData): boolean {
    return lcd.kind === "tmc" && lcd.data.perhapsExamMode
  }

  /** Whether the course is a courses.mooc.fi exam, whose id is an exam id; see {@link isExamMode}. */
  export function isMoocExam(lcd: LocalCourseData): boolean {
    return lcd.kind === "mooc" && !!lcd.data.examAnswerableUntil
  }

  /** Whether the course is a courses.mooc.fi exam whose answers closed before `now`, in epoch ms. */
  export function isClosedExam(lcd: LocalCourseData, now: number): boolean {
    const closesAt = lcd.kind === "mooc" ? Date.parse(lcd.data.examAnswerableUntil ?? "") : NaN
    return closesAt <= now
  }

  /**
   * The course's new exercises that can be downloaded: those in a chapter the student has not
   * unlocked yet wait, stored as new, until it opens.
   */
  export function getNewExercises(lcd: LocalCourseData): ExerciseIdentifier[] {
    return match(
      lcd,
      (tmc) => tmc.newExercises.map((neid) => makeTmcKind({ tmcExerciseId: neid })),
      (mooc) => {
        const awaiting = new Set(
          mooc.exercises
            .filter((exercise) => isChapterAwaitingUnlock(exercise.chapter))
            .map((exercise) => exercise.id),
        )
        return mooc.newExercises
          .filter((neid) => !awaiting.has(neid))
          .map((neid) => makeMoocKind({ moocExerciseId: neid }))
      },
    )
  }

  /**
   * The not yet opened chapter holding exercise `exerciseId`, if the course has one. Such an
   * exercise is not among {@link getExercises}.
   */
  export function getClosedChapterOf(
    lcd: LocalCourseData,
    exerciseId: ExerciseIdentifier,
  ): MoocClosedChapter | undefined {
    if (lcd.kind !== "mooc" || exerciseId.kind !== "mooc") {
      return undefined
    }
    const id = exerciseId.data.moocExerciseId
    return lcd.data.closedChapters?.find((chapter) =>
      chapter.exercises.some((exercise) => exercise.id === id),
    )
  }

  export function getExercises(lcd: LocalCourseData): LocalCourseExercise[] {
    return match(
      lcd,
      (tmc) => tmc.exercises.map(makeTmcKind),
      (mooc) => mooc.exercises.map(makeMoocKind),
    )
  }
}

/**
 * The course material page a mooc exercise is on, scrolled to the exercise's own block; `undefined`
 * when the backend sent no page. Coupled to the course material, which gives each exercise block
 * its exercise id as its element id.
 */
export function exerciseMaterialUrl(
  exercise: Pick<SharedMoocCourseExercise, "id" | "pageUrl">,
): string | undefined {
  const { id, pageUrl } = exercise
  if (pageUrl === undefined) {
    return undefined
  }
  try {
    const url = new URL(pageUrl)
    url.hash = id
    return url.toString()
  } catch {
    return pageUrl
  }
}

/**
 * The front page of the course a courses.mooc.fi material page belongs to. Coupled to
 * secret-project-331's `course_page_url`, which builds page URLs as
 * `<base>/org/<organization>/courses/<course>/<page path>`.
 */
export function moocCourseUrlOf(pageUrl: string): string | undefined {
  let url: URL
  try {
    url = new URL(pageUrl)
  } catch {
    return undefined
  }
  const coursePath = /^\/org\/[^/]+\/courses\/[^/]+/.exec(url.pathname)?.[0]
  return coursePath === undefined ? undefined : `${url.origin}${coursePath}`
}

/**
 * An exercise's state as the sidebar shows it: on disk (`opened`, `closed`), on its way
 * (`downloading`, `downloadFailed`), not downloaded (`missing`, `new` when the course
 * announced it, `expired` past its hard deadline), or on disk but gone from the course
 * (`removed`).
 */
export type ExerciseStatus =
  | "browserOnly"
  | "closed"
  | "downloading"
  | "downloadFailed"
  | "expired"
  | "missing"
  | "new"
  | "opened"
  | "removed"

export const FeedbackQuestionSchema = z.object({
  id: z.number(),
  kind: z.string(),
  lower: z.number().optional(),
  upper: z.number().optional(),
  question: z.string(),
})

export type FeedbackQuestion = z.infer<typeof FeedbackQuestionSchema>
