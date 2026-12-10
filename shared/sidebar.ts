import { z } from "zod"

import { CourseHomeActionSchema } from "./courseHome"
import type { BackendKind } from "./enum"
import { CourseIdentifierSchema, ExerciseIdentifierSchema } from "./enum"
import { RemedySchema } from "./remedy"
import { ExerciseMenuActionSchema, PartMenuActionSchema } from "./sidebarMenu"

const BackendKindSchema = z.enum(["tmc", "mooc"]) satisfies z.ZodType<BackendKind>

/** A deadline as a row or block prints it, worded on the host, e.g. "due in 6 days". */
export const SidebarDueSchema = z.object({
  text: z.string(),
  /** `warning` within a day of the deadline; `passed` once it is past. */
  tone: z.enum(["normal", "warning", "passed"]),
  /** ISO timestamp, for `<time datetime>`. */
  at: z.string(),
})

export type SidebarDue = z.infer<typeof SidebarDueSchema>

/**
 * Where an exercise stands, which picks its icon. `closed` is out of tries, deadline passed or
 * locked; `testsPass` is every local test passing with the answer not yet submitted.
 */
export const SidebarExerciseStatusSchema = z.enum([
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
])

export type SidebarExerciseStatus = z.infer<typeof SidebarExerciseStatusSchema>

/** One exercise row of a part. */
export const SidebarExerciseRowSchema = z.object({
  id: ExerciseIdentifierSchema,
  name: z.string(),
  status: SidebarExerciseStatusSchema,
  /**
   * The row's trailing word, e.g. "2 of 4 tests", "Grading…", "Passed 1/1", "Out of tries" or
   * "Deadline passed"; null when it would say nothing.
   */
  statusText: z.string().nullable(),
  /** The block names this exercise. */
  isCurrent: z.boolean(),
  /** The row's whole state as one phrase for screen readers, e.g. "passed, 1 of 1 points". */
  accessibleStatus: z.string(),
  /** What the row's context menu offers. */
  menu: z.array(ExerciseMenuActionSchema),
})

export type SidebarExerciseRow = z.infer<typeof SidebarExerciseRowSchema>

/** A part (mooc chapter or tmc part) of the shown course. */
export const SidebarPartSchema = z.object({
  /** Unique among the course's parts. */
  key: z.string(),
  name: z.string(),
  /** The soonest deadline still ahead or just missed; null when none matters. */
  due: SidebarDueSchema.nullable(),
  isDefaultOpen: z.boolean(),
  /**
   * Set for a part that takes no submissions yet or anymore. A locked part lists no exercise rows.
   * `reason` is one line, e.g. "Opens at 9.75 points in Osa 4. You have 2."; null on every locked
   * part after the first, which shows only its lock and name.
   */
  locked: z.object({ reason: z.string().nullable() }).nullable(),
  exercises: z.array(SidebarExerciseRowSchema),
  /** Browser exercises left out of `exercises`, and the course page they are done on. */
  browserExercises: z.object({ count: z.number(), url: z.string().nullable() }).nullable(),
  /** What the heading's context menu offers; empty for a locked part. */
  menu: z.array(PartMenuActionSchema),
})

export type SidebarPart = z.infer<typeof SidebarPartSchema>

/** What stops a course from working normally, with the one next step for it. */
export const SidebarCourseProblemSchema = z.object({
  kind: z.enum(["notEnrolled", "noAccess", "removed", "disabled"]),
  /** E.g. "You are no longer enrolled". */
  text: z.string(),
  /** `enrollAgain` for `notEnrolled`; `removeCourse` where only removing helps; null otherwise. */
  action: z.enum(["enrollAgain", "removeCourse"]).nullable(),
})

export type SidebarCourseProblem = z.infer<typeof SidebarCourseProblemSchema>

/** One added course in the course dropdown's list. */
export const SidebarCourseEntrySchema = z.object({
  id: CourseIdentifierSchema,
  title: z.string(),
  /** Groups the list: "MOOC.fi" for mooc, "TMC (legacy)" for tmc. */
  backend: BackendKindSchema,
  /** Set only when another added course has the same title, e.g. "fi-FI", to tell them apart. */
  distinction: z.string().nullable(),
  /** This window is the course's workspace ("Open now"). */
  isOpenNow: z.boolean(),
  isShown: z.boolean(),
  problem: SidebarCourseProblemSchema.nullable(),
})

export type SidebarCourseEntry = z.infer<typeof SidebarCourseEntrySchema>

/** What the block's buttons and text actions offer for its exercise. */
export const SidebarExerciseActionSchema = z.enum([
  "open",
  "runProgram",
  "runTests",
  "submit",
  "logInToSubmit",
  "nextExercise",
  "courseHome",
  "showResults",
  "getHelp",
  "exercisePage",
  "submissionHistory",
  "submissionSize",
  "modelSolution",
  "reset",
  "download",
])

export type SidebarExerciseAction = z.infer<typeof SidebarExerciseActionSchema>

/** The pinned block at the top of the course screen. */
export const SidebarBlockSchema = z.discriminatedUnion("kind", [
  /** In the course workspace, on an exercise: the active editor's, else the one last shown. */
  z.object({
    kind: z.literal("exercise"),
    exerciseId: ExerciseIdentifierSchema,
    name: z.string(),
    partName: z.string().nullable(),
    due: SidebarDueSchema.nullable(),
    status: SidebarExerciseStatusSchema,
    /** One sentence, e.g. "2 of 4 tests pass on your computer" or "Out of tries, 0 of 1 points". */
    statusLine: z.string(),
    /**
     * A sentence under the status line on what is held back and why: why a submission would be
     * refused, or that Run Tests waits for the grading; null when nothing is held back.
     */
    note: z.string().nullable(),
    /** Row 1's blue button, the same in every state: Run Program for a Python exercise. */
    primary: z.enum(["runProgram", "runTests"]),
    /** Exercise Page beside the primary on row 1; without one the primary spans the row. */
    hasExercisePage: z.boolean(),
    /** Run Tests is disabled while a submission is graded; `note` says so. */
    isRunTestsHeld: z.boolean(),
    /**
     * Row 2's buttons in order. One the exercise lacks keeps its place, empty, so the buttons
     * after it never move.
     */
    buttons: z.array(
      z.object({
        action: SidebarExerciseActionSchema.extract(["runTests", "getHelp", "modelSolution"]),
        isAvailable: z.boolean(),
      }),
    ),
    /** What leads on from this exercise, at the end of row 2. */
    nextSteps: z.array(
      SidebarExerciseActionSchema.extract(["logInToSubmit", "nextExercise", "courseHome"]),
    ),
    /** Null when no exercise after this one is left to do. */
    nextExercise: z.object({ id: ExerciseIdentifierSchema, name: z.string() }).nullable(),
    /** What the block's context menu offers. */
    menu: z.array(ExerciseMenuActionSchema),
    /** The More menu's items, in the order to show them. */
    actions: z.array(
      SidebarExerciseActionSchema.extract([
        "showResults",
        "submissionHistory",
        "submissionSize",
        "download",
        "submit",
        "reset",
      ]),
    ),
  }),
  /**
   * "Continue with X": outside the course workspace, or inside it with no exercise open. Null
   * `exercise` when nothing is left to do in the course.
   */
  z.object({
    kind: z.literal("continue"),
    exercise: z
      .object({
        id: ExerciseIdentifierSchema,
        name: z.string(),
        partName: z.string().nullable(),
        due: SidebarDueSchema.nullable(),
      })
      .nullable(),
    /** This window is the course's workspace, so the button opens the exercise, not the course. */
    isWorkspaceOpen: z.boolean(),
    /** Opening the course closes a folder open in this window now. */
    closesOpenFolder: z.boolean(),
  }),
])

export type SidebarBlock = z.infer<typeof SidebarBlockSchema>

/**
 * A line at the top of the list, most urgent first; the UI shows them in order. `text` is
 * worded on the host, the buttons follow from `kind`.
 */
export const SidebarNoticeSchema = z.discriminatedUnion("kind", [
  /**
   * Show reveals the first new exercise. Download when `canDownload`: some are not downloaded
   * and the setting does not download them by itself, or a download of them failed.
   */
  z.object({
    kind: z.literal("newExercises"),
    text: z.string(),
    partKey: z.string().nullable(),
    exerciseIds: z.array(ExerciseIdentifierSchema),
    canDownload: z.boolean(),
  }),
  /** Log In. */
  z.object({ kind: z.literal("loggedOut"), text: z.string() }),
  /** No button; the login check retries by itself. */
  z.object({ kind: z.literal("checkingLogin"), text: z.string() }),
  /** Try Again refreshes. */
  z.object({ kind: z.literal("offline"), text: z.string() }),
  /** Trust Workspace. */
  z.object({ kind: z.literal("restricted"), text: z.string() }),
  /** Enroll Again or Remove Course, as `problem.action` says. */
  z.object({
    kind: z.literal("courseProblem"),
    text: z.string(),
    problem: SidebarCourseProblemSchema,
  }),
  /** Offers adding the course's next run when `hasSuccessor`. */
  z.object({ kind: z.literal("courseEnded"), text: z.string(), hasSuccessor: z.boolean() }),
  /** Update. */
  z.object({ kind: z.literal("updates"), text: z.string() }),
  /** Try Again updates; one per failed exercise. */
  z.object({
    kind: z.literal("updateFailed"),
    text: z.string(),
    exerciseId: ExerciseIdentifierSchema,
  }),
  /** Dismiss. */
  z.object({ kind: z.literal("recentlyUpdated"), text: z.string() }),
  /** Dismiss. The course's own rule changed; `text` quotes the rule. */
  z.object({ kind: z.literal("courseRuleChanged"), text: z.string() }),
  /** Dismiss. */
  z.object({ kind: z.literal("lastExerciseReached"), text: z.string() }),
  /** Install. */
  z.object({ kind: z.literal("languageExtension"), text: z.string(), extensionId: z.string() }),
  /**
   * Something the student started on the course failed. Show Details sends `showErrorDetails`
   * with `detailsId` when set; dismissing sends `dismissFailure` with `serial`.
   */
  z.object({
    kind: z.literal("failure"),
    serial: z.number(),
    text: z.string(),
    /** `warning` for an action held back rather than failed. */
    tone: z.enum(["error", "warning"]),
    detailsId: z.string().nullable(),
    /** The failure's remedies, as buttons: a command sent as `runCommand`, a URL opened. */
    actions: z.array(RemedySchema).optional(),
  }),
])

export type SidebarNotice = z.infer<typeof SidebarNoticeSchema>

/** The account line at the bottom of the course list. */
export const SidebarAccountSchema = z.object({
  /** The MOOC.fi account's name, else its email; null when the session names neither. */
  name: z.string().nullable(),
  email: z.string().nullable(),
})

export type SidebarAccount = z.infer<typeof SidebarAccountSchema>

/** Links the empty screens offer. */
export const SidebarLinksSchema = z.object({
  createAccount: z.string(),
  installationGuide: z.string(),
})

/** Everything the TestMyCode sidebar shows, sent whole on every change. */
export const SidebarStateSchema = z.discriminatedUnion("screen", [
  z.object({ screen: z.literal("starting") }),
  /** Activation failed: Show Details, Try Again, Show Logs. */
  z.object({ screen: z.literal("degraded") }),
  /** Logged out with no course: the first-run screen. `isCheckingLogin` while that is not known yet. */
  z.object({
    screen: z.literal("loggedOut"),
    isCheckingLogin: z.boolean(),
    links: SidebarLinksSchema,
  }),
  z.object({
    screen: z.literal("noCourse"),
    account: SidebarAccountSchema,
    links: SidebarLinksSchema,
  }),
  z.object({
    screen: z.literal("course"),
    /** Null while logged out; a `loggedOut` notice then says so. */
    account: SidebarAccountSchema.nullable(),
    block: SidebarBlockSchema,
    course: z.object({
      id: CourseIdentifierSchema,
      title: z.string(),
      backend: BackendKindSchema,
      /** The course material on the web, for Open Course Material. */
      materialUrl: z.string().nullable(),
      /**
       * What missing a soft deadline costs, as a footnote under the list; null when no
       * exercise has a binding soft deadline, whose due text then reads "soft deadline …".
       */
      softDeadlinePenalty: z.string().nullable(),
      /** Course-level actions to offer in a menu, beyond what notices and rows offer. */
      actions: z.array(
        CourseHomeActionSchema.extract([
          "downloadAllExercises",
          "closeCompletedExercises",
          "findCourseOnline",
          "removeCourse",
        ]),
      ),
    }),
    /** Choosing another course from the list closes a folder open in this window now. */
    switchClosesOpenFolder: z.boolean(),
    courses: z.array(SidebarCourseEntrySchema),
    notices: z.array(SidebarNoticeSchema),
    parts: z.array(SidebarPartSchema),
  }),
])

export type SidebarState = z.infer<typeof SidebarStateSchema>

/** What the sidebar asks the host to do. */
export const SidebarActionSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("logIn") }),
  z.object({ kind: z.literal("logOut") }),
  z.object({ kind: z.literal("addCourse") }),
  z.object({ kind: z.literal("refresh") }),
  z.object({ kind: z.literal("trustWorkspace") }),
  z.object({ kind: z.literal("openSettings") }),
  z.object({ kind: z.literal("dismissFailure"), serial: z.number() }),
  /** Shows the course here, or opens its workspace when this window is another course's. */
  z.object({ kind: z.literal("selectCourse"), courseId: CourseIdentifierSchema }),
  z.object({ kind: z.literal("enrollAgain"), courseId: CourseIdentifierSchema }),
  z.object({
    kind: z.literal("course"),
    courseId: CourseIdentifierSchema,
    action: CourseHomeActionSchema,
  }),
  /** Acts on an exercise of the shown course; opening the course workspace first where needed. */
  z.object({
    kind: z.literal("exercise"),
    exerciseId: ExerciseIdentifierSchema,
    action: SidebarExerciseActionSchema,
  }),
  z.object({ kind: z.literal("installLanguageExtension"), extensionId: z.string() }),
])

export type SidebarAction = z.infer<typeof SidebarActionSchema>
