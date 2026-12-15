import { Err, Ok } from "ts-results"
import * as vscode from "vscode"

import type {
  ExerciseIdentifier,
  LocalCourseData,
  SharedMoocCourseExercise,
  SidebarState,
  SubmissionView,
} from "../../../shared/lib"
import {
  CourseIdentifier,
  ExerciseIdentifier as ExerciseIdentifierNs,
  LocalCourseData as LocalCourseDataNs,
  LocalCourseExercise,
  SidebarStateSchema,
} from "../../../shared/lib"
import type { ActionContext, ReadyActionContext } from "../../actions/types"
import type { WorkspaceExercise } from "../../api/workspaceManager"
import type WorkspaceManager from "../../api/workspaceManager"
import { ExerciseStatus } from "../../api/workspaceManager"
import type { NewExerciseHandling } from "../../config/settings"
import type { UserData } from "../../config/userdata"
import { failedLocallyView, testedLocallyView } from "../../panels/submissionView"
import type { PartView } from "../../ui/courseViewModel"
import { downloadedNewExercises } from "../../ui/downloadedNewExercises"
import { buildSidebarState, partPageUrl } from "../../ui/sidebar/sidebarState"
import { submissionViews } from "../../ui/submissionViews"
import {
  MOOC_COURSE_ID,
  moocCourseExercise,
  moocLocalCourse,
  tmcCourseExercise,
  tmcLocalCourse,
} from "../fixtures/courses"
import { idOfMoocCourse, idOfMoocExercise } from "../fixtures/identifiers"
import { createMockActionContext } from "../mocks/actionContext"
import { createSettingsMock } from "../mocks/settings"
import { makeTmpDirs } from "../utils"

const NOW = new Date("2026-06-01T12:00:00Z")
const IN_SIX_DAYS = "2026-06-07T12:00:00Z"
const IN_SIX_HOURS = "2026-06-01T18:00:00Z"
const YESTERDAY = "2026-05-31T12:00:00Z"

beforeAll(function () {
  const vscodeModule: object = vscode
  Object.defineProperty(vscodeModule, "env", { value: { language: "en" }, configurable: true })
})

afterEach(function () {
  submissionViews.clear()
  downloadedNewExercises.dismiss(idOfMoocCourse(MOOC_COURSE_ID))
  setFolders(undefined)
})

function setFolders(folders: readonly vscode.WorkspaceFolder[] | undefined): void {
  Object.defineProperty(vscode.workspace, "workspaceFolders", {
    value: folders,
    configurable: true,
  })
}

const BASICS = { name: "Osa 1", number: 1 } as const

function exercise(
  id: string,
  overrides: Partial<SharedMoocCourseExercise> = {},
): SharedMoocCourseExercise {
  return moocCourseExercise({ id, name: id, chapter: BASICS, ...overrides })
}

/** A course whose stored totals are the sum of its exercises, as the backend reports them. */
function course(
  exercises: SharedMoocCourseExercise[],
  overrides: { id?: string; title?: string; newExercises?: string[] } = {},
): LocalCourseData {
  return moocLocalCourse({
    id: overrides.id ?? MOOC_COURSE_ID,
    name: overrides.title ?? "mooc-python",
    title: overrides.title ?? "Ohjelmoinnin perusteet",
    exercises,
    awardedPoints: exercises.reduce((sum, ex) => sum + ex.awardedPoints, 0),
    availablePoints: exercises.reduce((sum, ex) => sum + ex.availablePoints, 0),
    newExercises: overrides.newExercises ?? [],
  })
}

function onDisk(of: LocalCourseData, exerciseId: string): WorkspaceExercise {
  return {
    id: idOfMoocExercise(exerciseId),
    courseId: LocalCourseDataNs.getCourseId(of),
    backend: "mooc",
    courseSlug: LocalCourseDataNs.getCourseName(of),
    exerciseSlug: exerciseId,
    status: ExerciseStatus.Open,
    uri: vscode.Uri.file(`/exercises/${exerciseId}`),
  }
}

interface Situation {
  courses: LocalCourseData[]
  onDisk?: WorkspaceExercise[]
  /** The course whose workspace this window is. */
  openCourse?: LocalCourseData
  isLoggedIn?: boolean
  newExercises?: NewExerciseHandling
}

function contextFor(situation: Situation): ReadyActionContext {
  const { courses, openCourse } = situation
  const [settings, settingValues] = createSettingsMock()
  settingValues.newExercises = situation.newExercises ?? "download"
  const courseOf = (id: CourseIdentifier): LocalCourseData | undefined =>
    courses.find((candidate) =>
      CourseIdentifier.equals(LocalCourseDataNs.getCourseId(candidate), id),
    )
  const storedExercise = (id: ExerciseIdentifier) => {
    for (const candidate of courses) {
      const found = LocalCourseDataNs.getExercises(candidate).find(
        (ex) =>
          ExerciseIdentifierNs.key(LocalCourseExercise.getId(ex)) === ExerciseIdentifierNs.key(id),
      )
      if (found) {
        return Ok({ course: candidate, exercise: found })
      }
    }
    return Err(new Error("No such exercise."))
  }
  return {
    ...createMockActionContext({
      loggedIn: situation.isLoggedIn ?? true,
      startup: {
        userData: {
          getCourses: () => courses,
          getCourse: (id: CourseIdentifier) => {
            const found = courseOf(id)
            return found ? Ok(found) : Err(new Error("No such course."))
          },
          getCourseBySlug: () => (openCourse ? Ok(openCourse) : Err(new Error("none"))),
          getExercise: storedExercise,
          getExerciseInClosedChapter: () => Err(new Error("none")),
        } as unknown as UserData,
        workspaceManager: {
          activeCourse: openCourse && LocalCourseDataNs.getCourseName(openCourse),
          activeCourseBackend: openCourse?.kind,
          getExercises: () => situation.onDisk ?? [],
        } as unknown as WorkspaceManager,
      },
    }),
    settings,
  }
}

/** The state, checked against the contract the webview validates it with. */
function build(
  actionContext: ActionContext | undefined,
  currentExercise?: WorkspaceExercise,
  pickedCourse?: CourseIdentifier,
): SidebarState {
  const state = buildSidebarState(
    actionContext,
    { pickedCourse, currentExercise, failures: [] },
    NOW,
  )
  const parsed = SidebarStateSchema.safeParse(state)
  expect(parsed.success, parsed.error?.message).toBe(true)
  return state
}

function courseScreen(state: SidebarState): Extract<SidebarState, { screen: "course" }> {
  if (state.screen !== "course") {
    throw new Error(`Expected the course screen, got ${state.screen}`)
  }
  return state
}

function exerciseBlock(state: SidebarState) {
  const { block } = courseScreen(state)
  if (block.kind !== "exercise") {
    throw new Error(`Expected an exercise block, got ${block.kind}`)
  }
  return block
}

function rowOf(state: SidebarState, exerciseId: string) {
  return courseScreen(state)
    .parts.flatMap((part) => part.exercises)
    .find(
      (row) =>
        ExerciseIdentifierNs.key(row.id) === ExerciseIdentifierNs.key(idOfMoocExercise(exerciseId)),
    )
}

let panelId = 900

function showView(exerciseId: string, view: SubmissionView): void {
  panelId += 1
  submissionViews.update({
    panel: {
      id: panelId,
      type: "ExerciseSubmission",
      exerciseId: idOfMoocExercise(exerciseId),
      backend: "mooc",
      exerciseName: exerciseId,
      courseTitle: "Ohjelmoinnin perusteet",
    },
    view,
    shouldReopen: false,
  })
}

/** The course workspace of `of`, on `exerciseId`. */
function inWorkspace(of: LocalCourseData, exerciseId: string, extra: Partial<Situation> = {}) {
  const current = onDisk(of, exerciseId)
  return {
    context: contextFor({ courses: [of], openCourse: of, onDisk: [current], ...extra }),
    current,
  }
}

describe("the sidebar's screens", function () {
  test("is starting until activation has built a context", function () {
    expect(build(undefined)).toEqual({ screen: "starting" })
  })

  test("says a failed activation is degraded", function () {
    const context = { ...createMockActionContext(), startup: { kind: "degraded", failures: {} } }
    expect(build(context as ActionContext)).toEqual({ screen: "degraded" })
  })

  test("shows the first-run screen logged out with no course, with its links", function () {
    const state = build(contextFor({ courses: [], isLoggedIn: false }))
    expect(state).toMatchObject({ screen: "loggedOut", isCheckingLogin: false })
    expect(state.screen === "loggedOut" && state.links.createAccount).toMatch(/\/signup$/)
  })

  test("asks for a course logged in with none", function () {
    expect(build(contextFor({ courses: [] }))).toMatchObject({ screen: "noCourse" })
  })

  test("shows the course logged out, with a notice to log in", function () {
    const state = courseScreen(
      build(contextFor({ courses: [course([exercise("a")])], isLoggedIn: false })),
    )
    expect(state.account).toBeNull()
    expect(state.notices.map((notice) => notice.kind)).toContain("loggedOut")
  })
})

describe("the exercise block", function () {
  test("a failing local run says how many tests pass; outside Python, Run Tests leads", function () {
    const of = course([exercise("a", { deadline: IN_SIX_DAYS })])
    const { context, current } = inWorkspace(of, "a")
    showView(
      "a",
      failedLocallyView(
        {
          runResult: {
            status: "TestsFailed",
            testResults: [
              { name: "one", successful: true, message: "", exception: [], points: [] },
              { name: "two", successful: true, message: "", exception: [], points: [] },
              { name: "three", successful: false, message: "no", exception: [], points: [] },
              { name: "four", successful: false, message: "no", exception: [], points: [] },
            ],
            logs: {},
          },
          styleValidation: null,
        } as never,
        1,
      ),
    )

    const state = build(context, current)
    const block = exerciseBlock(state)

    expect(block).toMatchObject({
      status: "inProgress",
      statusLine: "2 of 4 tests pass on your computer",
      note: null,
      primary: "runTests",
      isRunTestsHeld: false,
      buttons: ["getHelp"],
      nextSteps: [],
      partName: "Osa 1",
      due: { text: "due in 6 days", tone: "normal" },
    })
    expect(block.actions).toEqual([
      "showResults",
      "submissionHistory",
      "submissionSize",
      "submit",
      "reset",
    ])
    expect(rowOf(state, "a")).toMatchObject({ isCurrent: true, statusText: "2 of 4 tests" })
  })

  test("a submission that did not pass leaves the exercise in progress", function () {
    const of = course([exercise("a")])
    const { context, current } = inWorkspace(of, "a")
    showView("a", { ...testedLocallyView(1), phase: "finished", headline: "0 of 1 tests passed" })

    const state = build(context, current)

    expect(exerciseBlock(state)).toMatchObject({
      status: "inProgress",
      statusLine: "0 of 1 tests passed",
    })
    expect(rowOf(state, "a")?.accessibleStatus).toBe("in progress, 0 of 1 points")
  })

  test("all local tests passing keeps the primary, with Submit still only in the menu", function () {
    const of = course([exercise("a")])
    const { context, current } = inWorkspace(of, "a")
    showView("a", testedLocallyView(1))

    const state = build(context, current)

    expect(exerciseBlock(state)).toMatchObject({ status: "testsPass", primary: "runTests" })
    expect(exerciseBlock(state).actions).toContain("submit")
    expect(rowOf(state, "a")).toMatchObject({
      status: "testsPass",
      accessibleStatus: "tests pass, not submitted, 0 of 1 points",
    })
  })

  test("grading shows on the block and on its row, even while another row is current", function () {
    const of = course([exercise("a"), exercise("b")])
    const { context, current } = inWorkspace(of, "a")
    showView("a", { ...testedLocallyView(1), phase: "grading" })
    showView("b", { ...testedLocallyView(1), phase: "grading" })

    const state = build(context, current)

    expect(exerciseBlock(state)).toMatchObject({
      status: "grading",
      statusLine: "Submitted. Grading takes a moment.",
      isRunTestsHeld: true,
      note: "You can run the tests again once the grading is done.",
    })
    expect(rowOf(state, "b")).toMatchObject({ status: "grading", statusText: "Grading…" })
  })

  test("a passed exercise leads on to the next one, which the block names", function () {
    const of = course([
      exercise("a", { passed: true, awardedPoints: 1, deadline: IN_SIX_DAYS }),
      exercise("b"),
    ])
    const { context, current } = inWorkspace(of, "a")

    const state = build(context, current)

    expect(exerciseBlock(state)).toMatchObject({
      status: "passed",
      statusLine: "Passed, 1 of 1 points",
      primary: "runTests",
      nextSteps: ["nextExercise"],
      nextExercise: { name: "b" },
      due: null,
    })
    expect(exerciseBlock(state).buttons).not.toContain("getHelp")
    expect(rowOf(state, "a")?.statusText).toBe("Passed 1/1")
    expect(rowOf(state, "b")?.statusText).toBeNull()
  })

  test("the next exercise is judged at the state's own instant, right at a deadline", function () {
    const justMissed = new Date(NOW.getTime() - 1).toISOString()
    const stillOpen = new Date(NOW.getTime() + 60_000).toISOString()
    const of = course([
      exercise("a", { passed: true, awardedPoints: 1 }),
      exercise("b", { deadline: justMissed }),
      exercise("c", { deadline: stillOpen }),
    ])
    const { context, current } = inWorkspace(of, "a")

    expect(exerciseBlock(build(context, current)).nextExercise).toMatchObject({ name: "c" })
  })

  test("out of tries offers no Submit, Get Help or Reset, and keeps the model solution", function () {
    const of = course([
      exercise("a", {
        outOfTries: true,
        triesLeft: 0,
        maxTries: 1,
        deadline: IN_SIX_HOURS,
        hasModelSolution: true,
        pageUrl: "https://courses.mooc.fi/org/o/courses/c/chapter-1/page",
      }),
    ])
    const { context, current } = inWorkspace(of, "a")

    const state = build(context, current)
    const block = exerciseBlock(state)

    expect(block).toMatchObject({
      status: "closed",
      statusLine: "Out of tries, 0 of 1 points",
      note: "You have no tries left on a, so it can no longer be submitted.",
      primary: "runTests",
      buttons: ["exercisePage", "modelSolution"],
      nextSteps: ["courseHome"],
    })
    expect(block.actions).toEqual(["showResults", "submissionHistory", "submissionSize"])
    expect(rowOf(state, "a")?.statusText).toBe("Out of tries")
  })

  test("a passed deadline offers no Submit, and the part says the deadline passed", function () {
    const of = course([exercise("a", { deadline: YESTERDAY })])
    const { context, current } = inWorkspace(of, "a")

    const state = build(context, current)

    expect(exerciseBlock(state)).toMatchObject({
      status: "closed",
      statusLine: "Deadline passed, 0 of 1 points",
      note: "The deadline of a has passed, so it can no longer be submitted.",
      due: null,
    })
    expect(rowOf(state, "a")?.statusText).toBe("Deadline passed")
    expect(courseScreen(state).parts[0]?.due).toMatchObject({
      text: "deadline passed",
      tone: "passed",
    })
  })

  test("a deadline within a day is a warning", function () {
    const of = course([exercise("a", { deadline: IN_SIX_HOURS })])
    const { context, current } = inWorkspace(of, "a")

    expect(exerciseBlock(build(context, current)).due).toMatchObject({ tone: "warning" })
  })

  test("logged out, row 2 offers to log in to submit, beside the next exercise", function () {
    const of = course([exercise("a"), exercise("b")])
    const { context, current } = inWorkspace(of, "a", { isLoggedIn: false })

    const block = exerciseBlock(build(context, current))

    expect(block.nextSteps).toEqual(["logInToSubmit", "nextExercise"])
    expect(block.buttons).not.toContain("getHelp")
    expect(block.actions).toEqual(["showResults", "submissionSize"])
  })

  test("a passed exercise past its deadline offers neither Submit nor Get Help", function () {
    const of = course([
      exercise("a", { passed: true, awardedPoints: 1, deadline: YESTERDAY }),
      exercise("b"),
    ])
    const { context, current } = inWorkspace(of, "a")

    const block = exerciseBlock(build(context, current))

    expect(block.status).toBe("passed")
    expect(block.actions).not.toContain("submit")
    expect(block.menu).not.toContain("submit")
    expect(block.buttons).not.toContain("getHelp")
  })

  test("a passed exercise with nothing after it offers Course Home", function () {
    const of = course([exercise("a", { passed: true, awardedPoints: 1 })])
    const { context, current } = inWorkspace(of, "a")

    expect(exerciseBlock(build(context, current))).toMatchObject({
      nextExercise: null,
      nextSteps: ["courseHome"],
    })
  })

  test("an exercise that can still earn points but has nothing after it offers no next step", function () {
    const of = course([exercise("a")])
    const { context, current } = inWorkspace(of, "a")

    expect(exerciseBlock(build(context, current)).nextSteps).toEqual([])
  })

  test("a refusal the status line already gives is not repeated under it", function () {
    const of = course([exercise("a", { exerciseLocked: true })])
    const { context, current } = inWorkspace(of, "a")

    expect(exerciseBlock(build(context, current))).toMatchObject({
      status: "closed",
      statusLine: "The teacher has locked a, so it can no longer be submitted.",
      note: null,
    })
  })

  test("a Python exercise leads with Run Program, with Run Tests first on row 2", function () {
    const of = course([
      exercise("a", {
        hasModelSolution: true,
        pageUrl: "https://courses.mooc.fi/org/o/courses/c/chapter-1/page",
      }),
    ])
    const root = makeTmpDirs({ "src/main.py": "", "test/test_main.py": "" })
    const current = { ...onDisk(of, "a"), uri: vscode.Uri.file(root) }
    const context = contextFor({ courses: [of], openCourse: of, onDisk: [current] })

    expect(exerciseBlock(build(context, current))).toMatchObject({
      primary: "runProgram",
      buttons: ["runTests", "exercisePage", "getHelp", "modelSolution"],
    })
  })

  test("outside the workspace, the block offers to continue in the course workspace", function () {
    const of = course([exercise("a", { passed: true, awardedPoints: 1 }), exercise("b")])
    setFolders([{ uri: vscode.Uri.file("/weather-app"), name: "weather-app", index: 0 }])

    const state = courseScreen(build(contextFor({ courses: [of] }), onDisk(of, "a")))

    expect(state.block).toMatchObject({
      kind: "continue",
      exercise: { name: "b", partName: "Osa 1" },
      isWorkspaceOpen: false,
      closesOpenFolder: true,
    })
    expect(state.parts.flatMap((part) => part.exercises).some((row) => row.isCurrent)).toBe(false)
  })
})

test("rows name their standing in the words screen readers and the end-to-end tests use", function () {
  const of = course([
    exercise("fresh", { triesLeft: 1, maxTries: 3 }),
    exercise("done", { passed: true, awardedPoints: 1 }),
    exercise("spent", { outOfTries: true, triesLeft: 0, maxTries: 1 }),
    exercise("late", { deadline: YESTERDAY }),
  ])
  const state = build(contextFor({ courses: [of] }))

  expect(
    ["fresh", "done", "spent", "late"].map((id) => rowOf(state, id)?.accessibleStatus),
  ).toEqual([
    "not started, 0 of 1 points, 1 try left",
    "passed, 1 of 1 points",
    "out of tries, 0 of 1 points",
    "deadline passed, 0 of 1 points",
  ])
})

describe("the course list", function () {
  test("lists every course, the picked one shown, with a problem's next step", function () {
    const python = course([exercise("a", { awardedPoints: 1, passed: true })])
    const java = course([exercise("j")], {
      id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
      title: "Java",
    })
    const notEnrolled = moocLocalCourse({
      id: "dddddddd-dddd-4ddd-8ddd-dddddddddddd",
      title: "Data Analysis",
      notEnrolled: true,
    } as never)
    const legacy = tmcLocalCourse()

    const state = courseScreen(
      build(
        contextFor({ courses: [python, java, notEnrolled, legacy] }),
        undefined,
        LocalCourseDataNs.getCourseId(java),
      ),
    )

    expect(state.course.title).toBe("Java")
    expect(state.courses.map((entry) => [entry.title, entry.backend, entry.isShown])).toEqual([
      ["Ohjelmoinnin perusteet", "mooc", false],
      ["Java", "mooc", true],
      ["Data Analysis", "mooc", false],
      ["Python Course", "tmc", false],
    ])
    expect(state.courses[2]?.problem).toMatchObject({ kind: "notEnrolled", action: "enrollAgain" })
  })

  test("a course picked in this window wins over its workspace's course", function () {
    const python = course([exercise("a")])
    const java = course([exercise("j")], {
      id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
      title: "Java",
    })
    const context = contextFor({ courses: [python, java], openCourse: java })

    const picked = courseScreen(build(context, undefined, LocalCourseDataNs.getCourseId(python)))
    const unpicked = courseScreen(build(context))

    expect(picked.course.title).toBe("Ohjelmoinnin perusteet")
    expect(picked.block).toMatchObject({ kind: "continue", isWorkspaceOpen: false })
    expect(unpicked.course.title).toBe("Java")
    expect(unpicked.courses.find((entry) => entry.isOpenNow)?.title).toBe("Java")
  })
})

function failureNotice(serial: number) {
  return {
    kind: "failure",
    serial,
    text: "Could not download the exercises.",
    tone: "error",
    detailsId: null,
  } as const
}

test("failures of the shown course lead the notices, and another course's are left out", function () {
  const of = course([exercise("a")])
  const state = courseScreen(
    buildSidebarState(
      contextFor({ courses: [of], isLoggedIn: false }),
      {
        pickedCourse: undefined,
        currentExercise: undefined,
        failures: [
          { courseId: LocalCourseDataNs.getCourseId(of), notice: failureNotice(5) },
          {
            courseId: idOfMoocCourse("bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb"),
            notice: failureNotice(6),
          },
        ],
      },
      NOW,
    ),
  )

  expect(SidebarStateSchema.safeParse(state).success).toBe(true)
  expect(state.notices.map((notice) => notice.kind)).toEqual(["failure", "loggedOut"])
  expect(state.notices[0]).toMatchObject({ serial: 5 })
})

/** A chapter not unlocked yet, which opens at 9.75 points in Osa 1. */
function lockOf(chapterNumber: number) {
  return {
    name: `Osa ${chapterNumber}`,
    number: chapterNumber,
    lockingStatus: "NotUnlockedYet",
    lock: {
      reason: "requires_points",
      chapter: { id: "c1", name: "Osa 1", chapter_number: 1 },
      points_required: 9.75,
      points_given: 2,
    },
  } as const
}

describe("the parts", function () {
  test("a locked part shows one line and no rows, and only the first locked part has the line", function () {
    const of = course([
      exercise("a", { awardedPoints: 2, availablePoints: 3 }),
      exercise("b", { chapter: lockOf(2), availablePoints: 4 }),
      exercise("c", { chapter: lockOf(3), availablePoints: 5 }),
    ])

    const state = courseScreen(build(contextFor({ courses: [of] })))
    const [, second, third] = state.parts

    expect(second).toMatchObject({
      name: "2. Osa 2",
      exercises: [],
      locked: { reason: "Opens at 9.75 points in Osa 1. You have 2." },
    })
    expect(third).toMatchObject({ exercises: [], locked: { reason: null } })
  })

  test("a numbered course numbers its chapter headers and exercise rows as its material does", function () {
    const of = moocLocalCourse({
      exerciseNumbering: "per_chapter",
      exercises: [
        exercise("a", { name: "Hello", exerciseNumber: 3 }),
        exercise("b", { name: "Loops", chapter: { name: "Osa 2", number: 2 }, exerciseNumber: 1 }),
      ],
    })

    const state = courseScreen(build(contextFor({ courses: [of] })))

    expect(state.parts.map((part) => [part.name, part.exercises.map((row) => row.name)])).toEqual([
      ["1. Osa 1", ["1.3 Hello"]],
      ["2. Osa 2", ["2.1 Loops"]],
    ])
  })

  test("a course that numbers nothing shows bare names under numbered chapter headers", function () {
    const of = moocLocalCourse({
      exerciseNumbering: "off",
      exercises: [exercise("a", { name: "Hello", exerciseNumber: 3 })],
    })

    const [part] = courseScreen(build(contextFor({ courses: [of] }))).parts

    expect(part).toMatchObject({ name: "1. Osa 1", exercises: [{ name: "Hello" }] })
  })

  test("a chapter that leaves exercises out says how many, with the page they are on", function () {
    const unserved = { ...BASICS, unservedExerciseCount: 2 }
    const of = moocLocalCourse({
      exercises: [
        exercise("a", {
          chapter: unserved,
          pageUrl: "https://courses.mooc.fi/org/o/courses/c/osa-1",
        }),
        exercise("b", { chapter: { name: "Osa 2", number: 2 } }),
      ],
    })

    const [first, second] = courseScreen(build(contextFor({ courses: [of] }))).parts

    expect(first?.unlistedExercises).toEqual({
      count: 2,
      url: "https://courses.mooc.fi/org/o/courses/c/osa-1#a",
    })
    expect(second?.unlistedExercises).toBeNull()
  })

  test("browser exercises left out add to the count of exercises not in VS Code", function () {
    const of = moocLocalCourse({
      exercises: [
        exercise("a", { chapter: { ...BASICS, unservedExerciseCount: 1 } }),
        exercise("b", { chapter: { ...BASICS, unservedExerciseCount: 1 }, browserOnly: true }),
      ],
    })

    const [part] = courseScreen(build(contextFor({ courses: [of] }))).parts

    expect(part?.unlistedExercises?.count).toBe(2)
  })
})

function noticeWith(handling: NewExerciseHandling) {
  const of = course([exercise("a"), exercise("b"), exercise("c")], { newExercises: ["b", "c"] })
  const state = courseScreen(build(contextFor({ courses: [of], newExercises: handling })))
  return state.notices.find((notice) => notice.kind === "newExercises")
}

describe("the new-exercises notice", function () {
  test("names the count and part, with no Download when new exercises download by themselves", function () {
    expect(noticeWith("download")).toMatchObject({
      text: "2 new exercises in Osa 1",
      partKey: "chapter:1",
      canDownload: false,
    })
  })

  test("offers Download when the setting asks", function () {
    expect(noticeWith("ask")).toMatchObject({ canDownload: true })
  })

  test("counts a new exercise a download took off the course's list, until dismissed", function () {
    const of = course([exercise("a"), exercise("b")])
    downloadedNewExercises.add(idOfMoocCourse(MOOC_COURSE_ID), [idOfMoocExercise("b")])
    const context = contextFor({ courses: [of], onDisk: [onDisk(of, "b")] })

    expect(
      courseScreen(build(context)).notices.find((notice) => notice.kind === "newExercises"),
    ).toMatchObject({ text: "1 new exercise in Osa 1", canDownload: false })

    downloadedNewExercises.dismiss(idOfMoocCourse(MOOC_COURSE_ID))

    expect(
      courseScreen(build(context)).notices.some((notice) => notice.kind === "newExercises"),
    ).toBe(false)
  })

  test("keeps counting new exercises once they are downloaded, with nothing left to download", function () {
    const of = course([exercise("a"), exercise("b")], { newExercises: ["b"] })
    const state = courseScreen(
      build(contextFor({ courses: [of], onDisk: [onDisk(of, "b")], newExercises: "ask" })),
    )

    expect(state.notices.find((notice) => notice.kind === "newExercises")).toMatchObject({
      text: "1 new exercise in Osa 1",
      canDownload: false,
    })
    expect(rowOf(state, "b")?.accessibleStatus).toContain("new")
  })
})

describe("soft deadlines", function () {
  const IN_TEN_DAYS = "2026-06-11T12:00:00Z"

  function softCourse(softDeadline: string): LocalCourseData {
    return tmcLocalCourse({
      exercises: [
        tmcCourseExercise({ name: "part01-01_hello", softDeadline, deadline: IN_TEN_DAYS }),
      ],
      availablePoints: 1,
    })
  }

  test("a binding soft deadline reads as one, and the list explains its penalty", function () {
    const state = courseScreen(build(contextFor({ courses: [softCourse(IN_SIX_DAYS)] })))

    expect(state.block).toMatchObject({
      kind: "continue",
      exercise: { due: { text: "soft deadline in 6 days", tone: "normal" } },
    })
    expect(state.parts[0]?.due?.text).toBe("soft deadline in 6 days")
    expect(state.course.softDeadlinePenalty).toMatch(/75% of its points/)
  })

  test("past its soft deadline an exercise still takes submissions until the hard one", function () {
    const state = courseScreen(build(contextFor({ courses: [softCourse(YESTERDAY)] })))
    const [row] = state.parts[0]?.exercises ?? []

    expect(row?.status).toBe("notStarted")
    expect(state.block).toMatchObject({
      kind: "continue",
      exercise: { name: "01_hello", due: { text: "soft deadline passed", tone: "passed" } },
    })
    expect(state.parts[0]?.due).toMatchObject({ text: "soft deadline passed" })
  })

  test("a course with hard deadlines only has no penalty footnote", function () {
    const of = course([exercise("a", { deadline: IN_SIX_DAYS })])

    expect(courseScreen(build(contextFor({ courses: [of] }))).course.softDeadlinePenalty).toBeNull()
  })
})

describe("the context menus", function () {
  test("a row offers what its exercise allows, and the block offers the same for the current one", function () {
    const of = course([
      exercise("a", {
        hasModelSolution: true,
        pageUrl: "https://courses.mooc.fi/org/o/courses/c/p",
      }),
      exercise("b", { outOfTries: true, triesLeft: 0, maxTries: 1 }),
    ])
    const { context, current } = inWorkspace(of, "a")

    const state = build(context, current)

    expect(rowOf(state, "a")?.menu).toEqual(exerciseBlock(state).menu)
    expect(rowOf(state, "a")?.menu).toEqual(
      expect.arrayContaining(["open", "runTests", "submit", "exercisePage", "copyLink"]),
    )
    expect(rowOf(state, "b")?.menu).not.toContain("reset")
  })

  test("a row not on disk offers Download and no file action; logged out, no Download", function () {
    const of = course([exercise("a"), exercise("b")])
    const { current } = inWorkspace(of, "a")

    const loggedIn = build(
      contextFor({ courses: [of], openCourse: of, onDisk: [current] }),
      current,
    )
    const loggedOut = build(
      contextFor({ courses: [of], openCourse: of, onDisk: [current], isLoggedIn: false }),
      current,
    )

    expect(rowOf(loggedIn, "b")?.menu).toEqual(["open", "download"])
    expect(rowOf(loggedOut, "b")?.menu).toEqual(["open"])
  })

  test("the block's More menu offers Download exactly when the context menu does", function () {
    const of = course([exercise("a"), exercise("b")])
    const { current } = inWorkspace(of, "a")
    const blockOf = (isLoggedIn: boolean) =>
      exerciseBlock(
        build(contextFor({ courses: [of], openCourse: of, onDisk: [], isLoggedIn }), current),
      )

    expect(blockOf(true).actions).toContain("download")
    expect(blockOf(true).menu).toContain("download")
    expect(blockOf(false).actions).not.toContain("download")
    expect(blockOf(false).menu).not.toContain("download")
  })

  test("a part offers Download All while exercises are missing, and its page when it has one", function () {
    const of = course([
      exercise("a", { pageUrl: "https://courses.mooc.fi/org/o/courses/c/chapter-1/page#a" }),
      exercise("b"),
    ])
    const { current } = inWorkspace(of, "a")
    const withBoth = build(
      contextFor({ courses: [of], openCourse: of, onDisk: [current] }),
      current,
    )
    const noneMissing = build(
      contextFor({
        courses: [of],
        openCourse: of,
        onDisk: [current, onDisk(of, "b")],
      }),
      current,
    )

    expect(courseScreen(withBoth).parts[0]?.menu).toEqual([
      "downloadAll",
      "openPage",
      "collapseAll",
      "expandAll",
    ])
    expect(courseScreen(noneMissing).parts[0]?.menu).toEqual([
      "openPage",
      "collapseAll",
      "expandAll",
    ])
  })

  test("a locked part has no menu", function () {
    const lockedChapter = { name: "Osa 2", number: 2, lockingStatus: "NotUnlockedYet" } as const
    const locked = course([exercise("a"), exercise("c", { chapter: lockedChapter })])

    const state = courseScreen(build(contextFor({ courses: [locked] })))

    expect(state.parts.find((part) => part.locked)?.menu).toEqual([])
  })
})

describe("a part's page", function () {
  test("is the page of its first exercise with one, without the exercise's anchor", function () {
    const part = {
      exercises: [
        { materialUrl: undefined },
        { materialUrl: "https://courses.mooc.fi/org/o/courses/c/chapter-1/page#ex-1" },
      ],
    } as unknown as PartView

    expect(partPageUrl(part)).toBe("https://courses.mooc.fi/org/o/courses/c/chapter-1/page")
    expect(partPageUrl({ exercises: [] } as unknown as PartView)).toBeUndefined()
  })
})
