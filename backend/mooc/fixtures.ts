import path from "path"

import { MOCK_BACKEND_URL } from "../mockSession"

// Fixture data for the courses.mooc.fi (`/api/v0/exercise-services/client`) mock.
//
// Shapes mirror the vendored OpenAPI schemas. Ids are FIXED UUIDs so tests can hardcode them.
//
// NB on public_spec / model_solution_spec: the OpenAPI spec types them as opaque `{}`, but the
// CLI deserialises public_spec into tmc-mooc-client's PublicSpec, so the content here must be
// a valid tmc PublicSpec even though the mock's response validation treats it as free-form.
// See tmc-langs-rust/crates/tmc-mooc-client/src/exercise.rs.

export const DEFAULT_MOOC_MOCK_BASE_URL = MOCK_BACKEND_URL

// The host echoes the part's type into `AnswerFile.mime` unchecked, so only matching spelling
// across repos guards it. Keep in step with tmc-langs-rust's ANSWER_ARCHIVE_MIME and
// services/tmc/src/util/answerArchive.ts.
export const TMC_ARCHIVE_MIME = "application/x-zstd-compressed-tar"

const RESOURCES = path.resolve(__dirname, "..", "resources", "test-python-course")

export interface EditorPublicSpec {
  type: "editor"
  archive_name: string
  stub_download_url: string
  student_file_paths: string[]
  checksum: string
}

/**
 * A browser exercise's public spec. It carries the same archive members as an
 * editor one -- the IFrame still needs the stub -- so `type` is the only thing
 * telling a native client it can neither download nor submit this task.
 */
export interface BrowserPublicSpec {
  type: "browser"
  archive_name: string
  stub_download_url: string
  student_file_paths: string[]
  checksum: string
  browser_test: { runtime: "python"; script: string }
}

export type PublicSpec = EditorPublicSpec | BrowserPublicSpec

/**
 * What the `tmc` exercise service emits (`services/tmc/src/util/stateInterfaces.ts`)
 * and tmc-mooc-client deserializes. The backend forwards it only once the model
 * solution may be revealed, so a wrong shape here breaks every command on an
 * exercise the student has already solved -- see the `model_solution_spec` note
 * above on why the OpenAPI spec cannot catch that.
 */
export interface ModelSolutionSpec {
  type: "editor" | "browser"
  solution_download_url: string
}

export interface ExerciseTask {
  task_id: string
  order_number: number
  assignment: unknown
  /** Only a service declaring `supports_native_client` can be served to this client. */
  exercise_service_slug: string
  public_spec: PublicSpec
  /** Null as stored; the mock reveals {@link MoocExerciseFixture.modelSolution} per the reveal rule. */
  model_solution_spec: ModelSolutionSpec | null
}

export interface ExerciseSlide {
  slide_id: string
  exercise_id: string
  /** The nil UUID for an exam exercise, which `exam_id` names instead. */
  course_id: string
  exam_id?: string | null
  exercise_name: string
  exercise_order_number: number
  /** Counted by the mock from the course's `exercise_numbering`; absent for none. */
  exercise_number?: number | null
  model_solution_revealed?: boolean
  deadline: string | null
  tasks: ExerciseTask[]
  page_url: string | null
  chapter: {
    id: string
    name: string
    chapter_number: number
    locking_status: "unlocked" | "completed_and_locked" | "not_unlocked_yet" | null
    lock?: ChapterLock | null
    unserved_exercise_count?: number | null
  } | null
}

/** The earlier chapter a locked chapter waits on. */
export interface PrecedingChapter {
  id: string
  name: string
  chapter_number: number
}

/** Why a chapter takes no submissions from the student, as the host reports it. */
export type ChapterLock =
  | { reason: "closed_by_teacher" }
  | { reason: "locked_by_student" }
  | { reason: "requires_previous_completed"; chapter: PrecedingChapter | null }
  | {
      reason: "requires_points"
      chapter: PrecedingChapter
      points_required: number
      points_given: number
    }

export interface Course {
  id: string
  slug: string
  name: string
  description: string | null
  organization_name: string
  /** Absent, as from a host that predates it, means `not_set`. */
  ai_policy?: "not_set" | "no_ai" | "planning_only" | "limited" | "full_use" | "required"
  /** Absent, as from a host that predates it, means `off`. */
  exercise_numbering?: "per_chapter" | "course_wide" | "off"
  language_code?: string | null
  language_group_id?: string | null
  moved_to_course_id?: string | null
  closed_at?: string | null
  successor_course_id?: string | null
}

/** The nil UUID the host reports as the course of an exam exercise. */
export const NIL_UUID = "00000000-0000-0000-0000-000000000000"

/**
 * Deterministic grading result the mock returns for an exercise's submissions
 * (once polled past NoGradingYet):
 *   - `passing`       -> FullyGraded, full score
 *   - `failing`       -> FullyGraded, zero score: failing tests still grade, as on the host
 *   - `pendingManual` -> PendingManual (terminal-for-student), partial score
 *   - `compileFailed` -> FullyGraded, zero score, with the COMPILE_FAILED run result
 *   - `genericError`, `timedOut` -> Failed: a run that says nothing about the answer
 *   - `pending`       -> Pending forever: the sandbox never reports
 */
export type GradingOutcome =
  | "passing"
  | "failing"
  | "pendingManual"
  | "compileFailed"
  | "genericError"
  | "timedOut"
  | "pending"

export interface MoocExerciseFixture {
  slide: ExerciseSlide
  /** Slug used in the archive route path (`/mooc-archives/<slug>.tar.zst`). */
  archiveSlug: string
  /** Directory whose contents are packed into the served .tar.zst. */
  sourceDir: string
  gradingOutcome: GradingOutcome
  /** Served by `GET exercises/{id}` once the mock's reveal rule allows it. */
  modelSolution: ModelSolutionSpec
  /**
   * Submissions the student may make to one slide. Unset means unlimited, as an
   * exercise with `limit_number_of_tries` false; the count is per slide, and
   * every fixture slide is its exercise's only one.
   */
  maxTriesPerSlide?: number | undefined
}

const ORG = "Test Organization"
const ORG_SLUG = "test-organization"

export const pythonCourse: Course = {
  id: "11111111-1111-4111-8111-111111111111",
  slug: "mooc-python-course",
  name: "MOOC Python Course",
  description: "A test python course served by the local mooc mock backend.",
  organization_name: ORG,
  language_code: "en-US",
  language_group_id: "91000000-0000-4000-8000-000000000000",
}

export const extraCourse: Course = {
  id: "22222222-2222-4222-8222-222222222222",
  slug: "mooc-extra-course",
  name: "MOOC Extra Course",
  description: null,
  organization_name: ORG,
  language_code: "en-US",
  language_group_id: "92000000-0000-4000-8000-000000000000",
  ai_policy: "full_use",
}

// Holds the exercises that are not a plain submittable editor exercise, to reach host refusals
// and client branches the two courses above cannot.
export const variantsCourse: Course = {
  id: "33333333-3333-4333-8333-333333333333",
  slug: "mooc-variants-course",
  name: "MOOC Variants Course",
  description: null,
  organization_name: ORG,
  language_code: "en-US",
  language_group_id: "93000000-0000-4000-8000-000000000000",
}

// A course the student is NOT enrolled on; every submit gate starts with enrollment.
export const notEnrolledCourse: Course = {
  id: "44444444-4444-4444-8444-444444444444",
  slug: "mooc-unenrolled-course",
  name: "MOOC Unenrolled Course",
  description: null,
  organization_name: ORG,
  language_code: "en-US",
  language_group_id: "94000000-0000-4000-8000-000000000000",
}

// Enrolled on nothing by default (see its entry in `courses`), so listings the other fixtures
// define stay as they are; a test enrolls the student to use it. Its exercises' names collide
// once case and whitespace are ignored, or look like paths.
export const namesCourse: Course = {
  id: "55555555-5555-4555-8555-555555555555",
  slug: "mooc-names-course",
  name: "MOOC Names Course",
  description: null,
  organization_name: ORG,
  language_code: "fi-FI",
  language_group_id: "95000000-0000-4000-8000-000000000000",
}

// Fixed, not computed from now, so a request gets the same answer in every run and timezone.
const PAST_DEADLINE = "2000-01-01T00:00:00.000Z"
const FUTURE_DEADLINE = "2100-01-01T00:00:00.000Z"

export const EXAM_ID = "ab0ab0ab-0000-4000-8000-0000000000e0"

/** One task of a fixture slide; its position in the array is its order number. */
interface TaskFixture {
  taskId: string
  /** Decides the public spec shape: only an editor task is downloadable and submittable. */
  type: "editor" | "browser"
  /** Defaults to `tmc`, the only slug the mock serves. */
  serviceSlug?: string
}

const makeExercise = (params: {
  baseUrl: string
  exerciseId: string
  slideId: string
  /** Absent for an exam exercise, which has no course or page. */
  course?: Course
  examId?: string
  tasks: TaskFixture[]
  name: string
  order: number
  archiveSlug: string
  sourceDir: string
  studentFiles: string[]
  checksum: string
  gradingOutcome?: GradingOutcome
  deadline?: string
  maxTriesPerSlide?: number
}): MoocExerciseFixture => {
  const archiveUrl = `${params.baseUrl}/mooc-archives/${params.archiveSlug}.tar.zst`
  const archiveSpec = {
    archive_name: `${params.archiveSlug}.tar.zst`,
    stub_download_url: archiveUrl,
    student_file_paths: params.studentFiles,
    checksum: params.checksum,
  }
  return {
    archiveSlug: params.archiveSlug,
    sourceDir: params.sourceDir,
    gradingOutcome: params.gradingOutcome ?? "passing",
    maxTriesPerSlide: params.maxTriesPerSlide,
    modelSolution: {
      type: "editor",
      solution_download_url: archiveUrl,
    },
    slide: {
      slide_id: params.slideId,
      exercise_id: params.exerciseId,
      course_id: params.course?.id ?? NIL_UUID,
      exam_id: params.examId ?? null,
      exercise_name: params.name,
      exercise_order_number: params.order,
      deadline: params.deadline ?? null,
      page_url: params.course
        ? `${params.baseUrl}/org/${ORG_SLUG}/courses/${params.course.slug}/${params.archiveSlug}`
        : null,
      chapter: null,
      tasks: params.tasks.map((task, orderNumber) => ({
        task_id: task.taskId,
        order_number: orderNumber,
        assignment: [],
        exercise_service_slug: task.serviceSlug ?? "tmc",
        model_solution_spec: null,
        public_spec:
          task.type === "editor"
            ? { type: "editor", ...archiveSpec }
            : {
                type: "browser",
                ...archiveSpec,
                browser_test: { runtime: "python", script: "print('hello')" },
              },
      })),
    },
  }
}

// An id present in no course: drives the 404 path (not the 422 not-enrolled one) and the
// bulk-download error path.
export const nonexistentExerciseId = "ffffffff-0000-4000-8000-000000000000"

// The exercise of {@link notEnrolledCourse}; the backend answers 422 `not_enrolled`, not 404.
export const notEnrolledExerciseId = "eeeeeeee-0000-4000-8000-000000000000"

/**
 * An exam the student has started. It is answerable until `answerableUntil` unless a test ends it;
 * its exercises belong to no course.
 */
export interface MoocExamFixture {
  id: string
  name: string
  startedAt: string
  answerableUntil: string
  exercises: MoocExerciseFixture[]
}

export interface CourseWithExercises {
  course: Course
  /** Whether the student teaches or assists on the course. */
  staff: boolean
  /** Whether the mock's single student is enrolled; enrollment gates every other rule. */
  enrolled: boolean
  exercises: MoocExerciseFixture[]
}

export interface MoocFixtures {
  courses: CourseWithExercises[]
  exams: MoocExamFixture[]
  /** Flat lookup by exercise id across all courses. */
  exerciseById: Map<string, MoocExerciseFixture>
  /** Archive lookup by the slug used in the stub_download_url path. */
  exerciseByArchiveSlug: Map<string, MoocExerciseFixture>
  passingExercise: MoocExerciseFixture
  failingExercise: MoocExerciseFixture
  pendingManualExercise: MoocExerciseFixture
  browserExercise: MoocExerciseFixture
  mixedTaskExercise: MoocExerciseFixture
  pastDeadlineExercise: MoocExerciseFixture
  futureDeadlineExercise: MoocExerciseFixture
  limitedTriesExercise: MoocExerciseFixture
  notClientCapableExercise: MoocExerciseFixture
  spacedNameExercise: MoocExerciseFixture
  notEnrolledExercise: MoocExerciseFixture
  examExercise: MoocExerciseFixture
  collidingNameExercises: MoocExerciseFixture[]
  pathLikeNameExercise: MoocExerciseFixture
}

/**
 * The fixture courses and exercises, with every absolute URL pointing at `baseUrl`, where the
 * serving mock is reachable. Ids, names and checksums do not vary with `baseUrl`, so a test may
 * read them off the {@link DEFAULT_MOOC_MOCK_BASE_URL} set exported below.
 */
export const createMoocFixtures = (baseUrl: string): MoocFixtures => {
  // Exercise A lives in pythonCourse, exercise B in extraCourse, so bulk download-or-update must
  // find an exercise's course by scanning all enrolled courses' slides (the API has no
  // exercise -> course endpoint).
  // Names are free-form, as on courses.mooc.fi: no tmc-style "part<NN>-" prefix to group on.
  const passingExercise = makeExercise({
    baseUrl,
    exerciseId: "a1a1a1a1-0000-4000-8000-000000000001",
    slideId: "a1a1a1a1-0000-4000-8000-000000000101",
    course: pythonCourse,
    tasks: [{ taskId: "a1a1a1a1-0000-4000-8000-000000000201", type: "editor" }],
    name: "passing_exercise",
    order: 0,
    archiveSlug: "passing-exercise",
    sourceDir: path.join(RESOURCES, "part01-01_passing_exercise"),
    studentFiles: ["src/passing_exercise.py"],
    checksum: "mooc-checksum-passing",
  })

  const failingExercise = makeExercise({
    baseUrl,
    exerciseId: "b2b2b2b2-0000-4000-8000-000000000001",
    slideId: "b2b2b2b2-0000-4000-8000-000000000101",
    course: extraCourse,
    tasks: [{ taskId: "b2b2b2b2-0000-4000-8000-000000000201", type: "editor" }],
    name: "failing_exercise",
    order: 0,
    archiveSlug: "failing-exercise",
    sourceDir: path.join(RESOURCES, "part01-02_failing_exercise"),
    studentFiles: ["src/failing_exercise.py"],
    checksum: "mooc-checksum-failing",
    gradingOutcome: "failing",
  })

  // Reuses the failing exercise's source tree; only its grading outcome matters.
  const pendingManualExercise = makeExercise({
    baseUrl,
    exerciseId: "c3c3c3c3-0000-4000-8000-000000000001",
    slideId: "c3c3c3c3-0000-4000-8000-000000000101",
    course: extraCourse,
    tasks: [{ taskId: "c3c3c3c3-0000-4000-8000-000000000201", type: "editor" }],
    name: "pending_manual_exercise",
    order: 1,
    archiveSlug: "pending-manual-exercise",
    sourceDir: path.join(RESOURCES, "part01-02_failing_exercise"),
    studentFiles: ["src/failing_exercise.py"],
    checksum: "mooc-checksum-pending-manual",
    gradingOutcome: "pendingManual",
  })

  // Answered in the service's IFrame: a native client downloads and submits it only with
  // `--allow-browser-exercises`.
  const browserExercise = makeExercise({
    baseUrl,
    exerciseId: "d4d4d4d4-0000-4000-8000-000000000001",
    slideId: "d4d4d4d4-0000-4000-8000-000000000101",
    course: variantsCourse,
    tasks: [{ taskId: "d4d4d4d4-0000-4000-8000-000000000201", type: "browser" }],
    name: "browser_exercise",
    order: 0,
    archiveSlug: "browser-exercise",
    sourceDir: path.join(RESOURCES, "part01-01_passing_exercise"),
    studentFiles: ["src/passing_exercise.py"],
    checksum: "mooc-checksum-browser",
  })

  // Only the second task is submittable, so `TmcExerciseSlide::editor_task` must select, not
  // take the first.
  const mixedTaskExercise = makeExercise({
    baseUrl,
    exerciseId: "e5e5e5e5-0000-4000-8000-000000000001",
    slideId: "e5e5e5e5-0000-4000-8000-000000000101",
    course: variantsCourse,
    tasks: [
      { taskId: "e5e5e5e5-0000-4000-8000-000000000201", type: "browser" },
      { taskId: "e5e5e5e5-0000-4000-8000-000000000202", type: "editor" },
    ],
    name: "mixed_task_exercise",
    order: 1,
    archiveSlug: "mixed-task-exercise",
    sourceDir: path.join(RESOURCES, "part01-01_passing_exercise"),
    studentFiles: ["src/passing_exercise.py"],
    checksum: "mooc-checksum-mixed-task",
  })

  const pastDeadlineExercise = makeExercise({
    baseUrl,
    exerciseId: "f6f6f6f6-0000-4000-8000-000000000001",
    slideId: "f6f6f6f6-0000-4000-8000-000000000101",
    course: variantsCourse,
    tasks: [{ taskId: "f6f6f6f6-0000-4000-8000-000000000201", type: "editor" }],
    name: "past_deadline_exercise",
    order: 2,
    archiveSlug: "past-deadline-exercise",
    sourceDir: path.join(RESOURCES, "part01-01_passing_exercise"),
    studentFiles: ["src/passing_exercise.py"],
    checksum: "mooc-checksum-past-deadline",
    deadline: PAST_DEADLINE,
  })

  // A deadline that is set but has not passed must not refuse anything.
  const futureDeadlineExercise = makeExercise({
    baseUrl,
    exerciseId: "a7a7a7a7-0000-4000-8000-000000000001",
    slideId: "a7a7a7a7-0000-4000-8000-000000000101",
    course: variantsCourse,
    tasks: [{ taskId: "a7a7a7a7-0000-4000-8000-000000000201", type: "editor" }],
    name: "future_deadline_exercise",
    order: 3,
    archiveSlug: "future-deadline-exercise",
    sourceDir: path.join(RESOURCES, "part01-01_passing_exercise"),
    studentFiles: ["src/passing_exercise.py"],
    checksum: "mooc-checksum-future-deadline",
    deadline: FUTURE_DEADLINE,
  })

  // One try, so a second submit is refused and the model solution is revealed after the first.
  // It grades as failing, so full points are not what reveals the solution.
  const limitedTriesExercise = makeExercise({
    baseUrl,
    exerciseId: "b8b8b8b8-0000-4000-8000-000000000001",
    slideId: "b8b8b8b8-0000-4000-8000-000000000101",
    course: variantsCourse,
    tasks: [{ taskId: "b8b8b8b8-0000-4000-8000-000000000201", type: "editor" }],
    name: "limited_tries_exercise",
    order: 4,
    archiveSlug: "limited-tries-exercise",
    sourceDir: path.join(RESOURCES, "part01-01_passing_exercise"),
    studentFiles: ["src/passing_exercise.py"],
    checksum: "mooc-checksum-limited-tries",
    gradingOutcome: "failing",
    maxTriesPerSlide: 1,
  })

  // Its service lacks `supports_native_client`: the host hides the task and refuses a submit.
  const notClientCapableExercise = makeExercise({
    baseUrl,
    exerciseId: "c9c9c9c9-0000-4000-8000-000000000001",
    slideId: "c9c9c9c9-0000-4000-8000-000000000101",
    course: variantsCourse,
    tasks: [
      { taskId: "c9c9c9c9-0000-4000-8000-000000000201", type: "editor", serviceSlug: "quizzes" },
    ],
    name: "quiz_exercise",
    order: 5,
    archiveSlug: "quiz-exercise",
    sourceDir: path.join(RESOURCES, "part01-01_passing_exercise"),
    studentFiles: ["src/passing_exercise.py"],
    checksum: "mooc-checksum-quiz",
  })

  // Langs stores it on disk as the kebab-cased "exercise-1", so the client must not join it to
  // stored data by name.
  const spacedNameExercise = makeExercise({
    baseUrl,
    exerciseId: "dadadada-0000-4000-8000-000000000001",
    slideId: "dadadada-0000-4000-8000-000000000101",
    course: variantsCourse,
    tasks: [{ taskId: "dadadada-0000-4000-8000-000000000201", type: "editor" }],
    name: "Exercise 1",
    order: 6,
    archiveSlug: "spaced-name-exercise",
    sourceDir: path.join(RESOURCES, "part01-01_passing_exercise"),
    studentFiles: ["src/passing_exercise.py"],
    checksum: "mooc-checksum-spaced-name",
  })

  const notEnrolledExercise = makeExercise({
    baseUrl,
    exerciseId: notEnrolledExerciseId,
    slideId: "eeeeeeee-0000-4000-8000-000000000101",
    course: notEnrolledCourse,
    tasks: [{ taskId: "eeeeeeee-0000-4000-8000-000000000201", type: "editor" }],
    name: "unenrolled_exercise",
    order: 0,
    archiveSlug: "unenrolled-exercise",
    sourceDir: path.join(RESOURCES, "part01-01_passing_exercise"),
    studentFiles: ["src/passing_exercise.py"],
    checksum: "mooc-checksum-unenrolled",
  })

  const namesExercise = (
    suffix: string,
    name: string,
    order: number,
    archiveSlug: string,
  ): MoocExerciseFixture =>
    makeExercise({
      baseUrl,
      exerciseId: `${suffix.repeat(8)}-0000-4000-8000-000000000001`,
      slideId: `${suffix.repeat(8)}-0000-4000-8000-000000000101`,
      course: namesCourse,
      tasks: [{ taskId: `${suffix.repeat(8)}-0000-4000-8000-000000000201`, type: "editor" }],
      name,
      order,
      archiveSlug,
      sourceDir: path.join(RESOURCES, "part01-01_passing_exercise"),
      studentFiles: ["src/passing_exercise.py"],
      checksum: `mooc-checksum-${archiveSlug}`,
    })
  const collidingNameExercises = [
    namesExercise("5", "Hello World", 0, "names-hello-world"),
    namesExercise("6", "hello  world", 1, "names-hello-world-spaced"),
  ]
  const pathLikeNameExercise = namesExercise(
    "7",
    '../Week 1/Sums: "a" <b> & c\\d?*.',
    2,
    "names-path-like",
  )

  // Answerable and in no course, so its submissions' gradings stay hidden.
  const examExercise = makeExercise({
    baseUrl,
    exerciseId: "ab0ab0ab-0000-4000-8000-000000000001",
    slideId: "ab0ab0ab-0000-4000-8000-000000000101",
    examId: EXAM_ID,
    tasks: [{ taskId: "ab0ab0ab-0000-4000-8000-000000000201", type: "editor" }],
    name: "exam_exercise",
    order: 0,
    archiveSlug: "exam-exercise",
    sourceDir: path.join(RESOURCES, "part01-01_passing_exercise"),
    studentFiles: ["src/passing_exercise.py"],
    checksum: "mooc-checksum-exam",
  })
  const exams: MoocExamFixture[] = [
    {
      id: EXAM_ID,
      name: "Mock exam",
      startedAt: PAST_DEADLINE,
      answerableUntil: FUTURE_DEADLINE,
      exercises: [examExercise],
    },
  ]

  const courses: CourseWithExercises[] = [
    { course: pythonCourse, staff: false, enrolled: true, exercises: [passingExercise] },
    {
      course: extraCourse,
      staff: false,
      enrolled: true,
      exercises: [failingExercise, pendingManualExercise],
    },
    {
      course: variantsCourse,
      staff: false,
      enrolled: true,
      exercises: [
        browserExercise,
        mixedTaskExercise,
        pastDeadlineExercise,
        futureDeadlineExercise,
        limitedTriesExercise,
        notClientCapableExercise,
        spacedNameExercise,
      ],
    },
    { course: notEnrolledCourse, staff: false, enrolled: false, exercises: [notEnrolledExercise] },
    {
      course: namesCourse,
      staff: false,
      enrolled: false,
      exercises: [...collidingNameExercises, pathLikeNameExercise],
    },
  ]

  const exerciseById = new Map<string, MoocExerciseFixture>()
  const exerciseByArchiveSlug = new Map<string, MoocExerciseFixture>()
  for (const { exercises } of courses) {
    for (const exercise of exercises) {
      exerciseById.set(exercise.slide.exercise_id, exercise)
      exerciseByArchiveSlug.set(exercise.archiveSlug, exercise)
    }
  }
  for (const exercise of exams.flatMap((exam) => exam.exercises)) {
    exerciseById.set(exercise.slide.exercise_id, exercise)
    exerciseByArchiveSlug.set(exercise.archiveSlug, exercise)
  }

  return {
    courses,
    exams,
    exerciseById,
    exerciseByArchiveSlug,
    passingExercise,
    failingExercise,
    pendingManualExercise,
    browserExercise,
    mixedTaskExercise,
    pastDeadlineExercise,
    futureDeadlineExercise,
    limitedTriesExercise,
    notClientCapableExercise,
    spacedNameExercise,
    notEnrolledExercise,
    examExercise,
    collidingNameExercises,
    pathLikeNameExercise,
  }
}

// The default-address fixture set, for readers that only need ids and names.
export const {
  courses,
  exams,
  exerciseById,
  exerciseByArchiveSlug,
  passingExercise,
  failingExercise,
  pendingManualExercise,
  browserExercise,
  mixedTaskExercise,
  pastDeadlineExercise,
  futureDeadlineExercise,
  limitedTriesExercise,
  notClientCapableExercise,
  spacedNameExercise,
  notEnrolledExercise,
  examExercise,
  collidingNameExercises,
  pathLikeNameExercise,
} = createMoocFixtures(DEFAULT_MOOC_MOCK_BASE_URL)

/** The account a fresh or reset mock's tokens act for. */
export const MOCK_DEFAULT_USER_ID = "5c1b6f0e-6b52-4d0a-9a43-2f0c3e6a7d11"

export const MOCK_USER_NAME = "Mock Student"
export const MOCK_USER_EMAIL = "mock.student@example.com"
