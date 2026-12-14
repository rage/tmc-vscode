import type {
  LocalExercise,
  LocalTmcExercise,
  MoocCourse,
  CourseProgress,
  TmcExerciseSlide,
} from "../../../shared/langsSchema"
import { makeTmcKind } from "../../../shared/lib"
import type { LocalExerciseUpdates } from "../../api/langs"

const tmcExerciseUpdates: LocalExerciseUpdates = {
  updated: [makeTmcKind({ tmcExerciseId: 2 })],
  removed: [],
}

const moocExerciseUpdates: LocalExerciseUpdates = { updated: [], removed: [] }

const closedExercisesPythonCourse: string[] = ["other_world"]

const localPythonCourseExercises: LocalTmcExercise[] = [
  {
    "course-id": 0,
    "course-slug": "test-python-course",
    "exercise-id": 1,
    "exercise-path": "/tmc/vscode/test-python-course/hello_world",
    "exercise-slug": "hello_world",
  },
  {
    "course-id": 0,
    "course-slug": "test-python-course",
    "exercise-id": 2,
    "exercise-path": "/tmc/vscode/test-python-course/other_world",
    "exercise-slug": "other_world",
  },
]

const localExercises: LocalExercise[] = localPythonCourseExercises.map((x) => ({
  backend: "tmc",
  ...x,
}))

// mooc fixtures (courses.mooc.fi, UUID-keyed)

const MOOC_COURSE_UUID = "018f6f9b-1c2d-7e3f-8a4b-5c6d7e8f9a0b"
const MOOC_EXERCISE_UUID = "550e8400-e29b-41d4-a716-446655440000"
const MOOC_TASK_UUID = "67e55044-10b1-426f-9247-bb680e5fe0c8"

const moocCourse: MoocCourse = {
  id: MOOC_COURSE_UUID,
  slug: "mooc-python-course",
  name: "Mooc Python",
  description: "A mooc course",
  organization_name: "University of Helsinki",
  ai_policy: "not_set",
  exercise_numbering: "off",
  closed_at: null,
  is_enrolled: null,
  is_staff: false,
  language_code: null,
  language_group_id: null,
  moved_to_course_id: null,
  successor_course_id: null,
  url: null,
}

const moocExerciseSlides: TmcExerciseSlide[] = [
  {
    slide_id: MOOC_COURSE_UUID,
    exercise_id: MOOC_EXERCISE_UUID,
    course_id: MOOC_COURSE_UUID,
    exercise_name: "mooc_hello",
    exercise_order_number: 0,
    exercise_number: null,
    model_solution_revealed: false,
    deadline: null,
    page_url: null,
    chapter: null,
    exam_id: null,
    tasks: [
      {
        task_id: MOOC_TASK_UUID,
        order_number: 0,
        public_spec: null,
        model_solution_spec: null,
        checksum: null,
        assignment: null,
        exercise_service_slug: "tmc",
      },
    ],
  },
]

const moocEnrolledCourses: MoocCourse[] = [moocCourse]

// The user's progress for `moocCourse`: the one exercise passed with full points.
const moocCourseProgress: CourseProgress = {
  course_id: MOOC_COURSE_UUID,
  exercises: [
    {
      exercise_id: MOOC_EXERCISE_UUID,
      score_given: 1,
      score_maximum: 1,
      completed: true,
      attempted: true,
      standing: "Passed",
      max_tries: null,
      tries_left: null,
      pending_teacher_review: null,
      exercise_locked: false,
      exercise_number: null,
      reviewing_stage: null,
      teacher_review: null,
    },
  ],
  closed_chapters: [],
}

export {
  closedExercisesPythonCourse,
  localExercises,
  MOOC_COURSE_UUID,
  MOOC_EXERCISE_UUID,
  MOOC_TASK_UUID,
  moocCourse,
  moocCourseProgress,
  moocEnrolledCourses,
  moocExerciseSlides,
  moocExerciseUpdates,
  tmcExerciseUpdates,
}
