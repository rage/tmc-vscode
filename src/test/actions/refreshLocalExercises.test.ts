import { Err, Ok } from "ts-results"

import type { LocalCourseData } from "../../../shared/lib"
import { makeMoocKind } from "../../../shared/lib"
import { moocExerciseLayouts, refreshLocalExercises } from "../../actions/refreshLocalExercises"
import type { ReadyActionContext } from "../../actions/types"
import type Langs from "../../api/langs"
import type WorkspaceManager from "../../api/workspaceManager"
import { ExerciseStatus } from "../../api/workspaceManager"
import type { UserData } from "../../config/userdata"
import type { MoocLocalCourseData } from "../../storage/data"
import { moocCourseData } from "../fixtures/courses"
import { idOfMoocCourse, idOfMoocExercise } from "../fixtures/identifiers"
import { createMockActionContext } from "../mocks/actionContext"
import type { TMCMockValues } from "../mocks/tmc"
import { createTMCMock } from "../mocks/tmc"
import type { UserDataMockValues } from "../mocks/userdata"
import { createUserDataMock } from "../mocks/userdata"
import type { WorkspaceManagerMockValues } from "../mocks/workspaceManager"
import { createWorkspaceMangerMock } from "../mocks/workspaceManager"

suite("refreshLocalExercises action", function () {
  let tmcMock: Langs
  let tmcMockValues: TMCMockValues
  let userDataMock: UserData
  let userDataMockValues: UserDataMockValues
  let workspaceManagerMock: WorkspaceManager
  let workspaceManagerMockValues: WorkspaceManagerMockValues

  const actionContext = (): ReadyActionContext =>
    createMockActionContext({
      startup: {
        langs: tmcMock,
        userData: userDataMock,
        workspaceManager: workspaceManagerMock,
      },
    })

  beforeEach(function () {
    ;[tmcMock, tmcMockValues] = createTMCMock()
    ;[userDataMock, userDataMockValues] = createUserDataMock()
    ;[workspaceManagerMock, workspaceManagerMockValues] = createWorkspaceMangerMock()
  })

  test("should set exercises to WorkspaceManager", async function () {
    const result = await refreshLocalExercises(actionContext())
    expect(result).toBe(Ok.EMPTY)
    expect(workspaceManagerMock.setExercises).toHaveBeenCalledTimes(1)
  })

  test("uses a scan it is given instead of asking the CLI", async function () {
    const scan = { localExercises: Ok([]), settings: Ok({ projects_dir: "/projects" }) }
    const result = await refreshLocalExercises(actionContext(), scan)
    expect(result).toBe(Ok.EMPTY)
    expect(tmcMock.listLocalExercises).not.toHaveBeenCalled()
    expect(tmcMock.listSettings).not.toHaveBeenCalled()
    expect(workspaceManagerMock.setExercises).toHaveBeenCalledWith([], true, false)
  })

  test("should work without any courses", async function () {
    userDataMockValues.getCourses = []
    const result = await refreshLocalExercises(actionContext())
    expect(result).toBe(Ok.EMPTY)
  })

  test("keeps the statuses already shown, unrecorded, when the settings are unreadable", async function () {
    tmcMockValues.listSettings = Err(new Error())
    const result = await refreshLocalExercises(actionContext())
    expect(result).toBe(Ok.EMPTY)
    expect(workspaceManagerMock.setExercises).toHaveBeenCalledWith(
      [
        expect.objectContaining({ exerciseSlug: "hello_world", status: ExerciseStatus.Open }),
        expect.objectContaining({ exerciseSlug: "other_world", status: ExerciseStatus.Closed }),
      ],
      false,
      false,
    )
  })

  test("defaults an exercise not shown before to open when the settings are unreadable", async function () {
    tmcMockValues.listSettings = Err(new Error())
    workspaceManagerMockValues.getExercises = []
    await refreshLocalExercises(actionContext())
    expect(workspaceManagerMock.setExercises).toHaveBeenCalledWith(
      [
        expect.objectContaining({ status: ExerciseStatus.Open }),
        expect.objectContaining({ status: ExerciseStatus.Open }),
      ],
      false,
      false,
    )
  })

  test("should default to open when a closed-exercise setting is malformed", async function () {
    tmcMockValues.listSettings = Ok({
      "closed-exercises-for:test-python-course": { notAnArray: true },
    })
    const result = await refreshLocalExercises(actionContext())
    expect(result).toBe(Ok.EMPTY)
    expect(workspaceManagerMock.setExercises).toHaveBeenCalledWith(
      expect.arrayContaining([expect.objectContaining({ status: ExerciseStatus.Open })]),
      true,
      false,
    )
  })

  test("should close the exercises the settings list as closed", async function () {
    const result = await refreshLocalExercises(actionContext())
    expect(result).toBe(Ok.EMPTY)
    expect(workspaceManagerMock.setExercises).toHaveBeenCalledWith(
      expect.arrayContaining([
        expect.objectContaining({ exerciseSlug: "other_world", status: ExerciseStatus.Closed }),
      ]),
      true,
      false,
    )
  })

  test("should not replace the known exercises when the listing fails", async function () {
    // A failed listing says nothing about what is on disk; setting an empty list
    // would drop every exercise out of the workspace.
    tmcMockValues.listLocalExercises = Err(new Error())
    const result = await refreshLocalExercises(actionContext())
    expect(result.err).toBe(true)
    expect(workspaceManagerMock.setExercises).not.toHaveBeenCalled()
  })

  test("should return error if WorkspaceManager operation fails", async function () {
    workspaceManagerMockValues.setExercises = Err(new Error())
    const result = await refreshLocalExercises(actionContext())
    expect(result.val).toBeInstanceOf(Error)
  })

  test("passes the numbered name and material order of a mooc exercise, and the refresh flag", async function () {
    userDataMockValues.getCourses = [
      makeMoocKind(
        moocCourseData({
          id: "course-uuid-1",
          exerciseNumbering: "per_chapter",
          exercises: [
            {
              id: "exercise-uuid-1",
              name: "Hello",
              availablePoints: 1,
              awardedPoints: 0,
              deadline: null,
              passed: false,
              exerciseNumber: 3,
              chapter: { name: "Basics", number: 2 },
            },
          ],
        }),
      ) as LocalCourseData,
    ]
    tmcMockValues.listLocalExercises = Ok([
      {
        backend: "mooc",
        "course-slug": "c",
        "course-id": "course-uuid-1",
        "exercise-slug": "hello",
        "exercise-id": "exercise-uuid-1",
        "exercise-path": "/mooc/hello",
      },
      {
        backend: "mooc",
        "course-slug": "c",
        "course-id": "course-uuid-1",
        "exercise-slug": "removed_one",
        "exercise-id": "exercise-uuid-2",
        "exercise-path": "/mooc/removed",
      },
    ])

    await refreshLocalExercises(actionContext(), undefined, true)

    expect(workspaceManagerMock.setExercises).toHaveBeenCalledWith(
      [
        expect.objectContaining({ exerciseSlug: "hello", displayName: "2.3 Hello", order: 0 }),
        expect.not.objectContaining({ displayName: expect.anything() }),
      ],
      true,
      true,
    )
  })

  test("should set mooc course exercises with the mooc backend", async function () {
    const moocCourse: MoocLocalCourseData = moocCourseData({
      id: "course-uuid-1",
      name: "mooc-python-course",
      title: "Mooc Python",
    })
    userDataMockValues.getCourses = [makeMoocKind(moocCourse) as LocalCourseData]
    // A mooc entry is matched to its course by course id, since its on-disk slug
    // is derived locally and need not equal the course name the workspace uses.
    tmcMockValues.listLocalExercises = Ok([
      {
        backend: "mooc",
        "course-slug": "mooc-python-course-2",
        "course-id": "course-uuid-1",
        "exercise-slug": "mooc_hello",
        "exercise-id": "exercise-uuid-1",
        "exercise-path": "/mooc/hello",
      },
    ])

    const result = await refreshLocalExercises(actionContext())
    expect(result).toBe(Ok.EMPTY)
    expect(workspaceManagerMock.setExercises).toHaveBeenCalledWith(
      [
        expect.objectContaining({
          id: idOfMoocExercise("exercise-uuid-1"),
          courseId: idOfMoocCourse("course-uuid-1"),
          backend: "mooc",
          courseSlug: "mooc-python-course",
          exerciseSlug: "mooc_hello",
          status: ExerciseStatus.Open,
        }),
      ],
      true,
      false,
    )
  })

  test("should list every course's exercises in one call", async function () {
    await refreshLocalExercises(actionContext())
    expect(tmcMock.listLocalExercises).toHaveBeenCalledTimes(1)
  })

  test("should read every course's closed exercises in one call", async function () {
    await refreshLocalExercises(actionContext())
    expect(tmcMock.listSettings).toHaveBeenCalledTimes(1)
    expect(tmcMock.getSetting).not.toHaveBeenCalled()
  })
})

const moocExercise = (id: string, name: string, exerciseNumber?: number) => ({
  id,
  name,
  availablePoints: 1,
  awardedPoints: 0,
  deadline: null,
  passed: false,
  ...(exerciseNumber === undefined ? {} : { exerciseNumber }),
})
const courseOf = (data: Partial<MoocLocalCourseData>): LocalCourseData =>
  makeMoocKind(moocCourseData(data)) as LocalCourseData

suite("moocExerciseLayouts", function () {
  test("orders the listed exercises by material order, under their numbered names", function () {
    const layouts = moocExerciseLayouts(
      courseOf({
        exerciseNumbering: "course_wide",
        exercises: [moocExercise("b", "Second", 2), moocExercise("a", "First", 1)],
      }),
    )

    expect([...layouts]).toEqual([
      ["b", { displayName: "2 Second", order: 0 }],
      ["a", { displayName: "1 First", order: 1 }],
    ])
  })

  test("puts a closed chapter's exercises after the listed ones, by chapter and number", function () {
    const closed = (number: number, exercises: ReturnType<typeof moocExercise>[]) => ({
      name: `Chapter ${number}`,
      number,
      opensAt: "2100-01-01T00:00:00Z",
      exercises,
    })
    const layouts = moocExerciseLayouts(
      courseOf({
        exerciseNumbering: "per_chapter",
        exercises: [moocExercise("open", "Open", 1)],
        closedChapters: [
          closed(5, [moocExercise("later", "Later", 1)]),
          closed(4, [moocExercise("second", "Second", 2), moocExercise("first", "First", 1)]),
        ],
      }),
    )

    expect([...layouts].map(([id, layout]) => [id, layout.order])).toEqual([
      ["open", 0],
      ["first", 1],
      ["second", 2],
      ["later", 3],
    ])
    expect(layouts.get("first")?.displayName).toBe("4.1 First")
  })

  test("leaves out an exercise of a closed chapter that was never seen open", function () {
    const layouts = moocExerciseLayouts(
      courseOf({
        closedChapters: [
          {
            name: "",
            number: 2,
            opensAt: "2100-01-01T00:00:00Z",
            exercises: [moocExercise("unseen", "")],
          },
        ],
      }),
    )

    expect(layouts.size).toBe(0)
  })
})
