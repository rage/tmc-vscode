import { Err, Ok } from "ts-results"

import type { CourseIdentifier, LocalCourseData } from "../../../shared/lib"
import {
  CourseIdentifier as CourseIdentifierNs,
  LocalCourseData as LocalCourseDataNs,
  makeMoocKind,
} from "../../../shared/lib"
import { checkForExerciseUpdates } from "../../actions"
import type { ReadyActionContext } from "../../actions/types"
import type Langs from "../../api/langs"
import type { UncheckedCourse } from "../../api/langs"
import type { UserData } from "../../config/userdata"
import { InsufficientScopeError, NotFoundError } from "../../errors"
import type { MoocLocalCourseData } from "../../storage/data"
import { moocCourseData, moocCourseExercise } from "../fixtures/courses"
import {
  idOfMoocCourse,
  idOfMoocExercise,
  idOfTmcCourse,
  idOfTmcExercise,
} from "../fixtures/identifiers"
import { createMockActionContext } from "../mocks/actionContext"
import type { TMCMockValues } from "../mocks/tmc"
import { createTMCMock } from "../mocks/tmc"
import type { UserDataMockValues } from "../mocks/userdata"
import { createUserDataMock } from "../mocks/userdata"

// The default userData mock exposes a single tmc course (id 0) whose exercises
// are `1: hello_world` and `2: other_world`.
const tmcOutdated = {
  courseId: idOfTmcCourse(0),
  exerciseId: idOfTmcExercise(2),
  exerciseName: "other_world",
}

const moocCourse: MoocLocalCourseData = moocCourseData({
  id: "instance-uuid-1",
  name: "mooc-python-course",
  title: "Mooc Python",
  availablePoints: 1,
  exercises: [moocCourseExercise({ id: "mooc-ex-1", name: "mooc_hello" })],
})

const moocOutdated = {
  courseId: idOfMoocCourse("instance-uuid-1"),
  exerciseId: idOfMoocExercise("mooc-ex-1"),
  exerciseName: "mooc_hello",
}

suite("checkForExerciseUpdates action", function () {
  let tmcMock: Langs
  let tmcMockValues: TMCMockValues
  let userDataMock: UserData
  let userDataMockValues: UserDataMockValues

  const actionContext = (): ReadyActionContext =>
    createMockActionContext({ startup: { langs: tmcMock, userData: userDataMock } })

  beforeEach(function () {
    ;[tmcMock, tmcMockValues] = createTMCMock()
    ;[userDataMock, userDataMockValues] = createUserDataMock()
  })

  test("should return exercise updates", async function () {
    const result = await checkForExerciseUpdates(actionContext())
    expect(result.outdated).toEqual([tmcOutdated])
  })

  test("should respect forceRefresh option", async function () {
    userDataMockValues.getCourses = [
      ...userDataMockValues.getCourses,
      makeMoocKind(moocCourse) as LocalCourseData,
    ]
    for (const forceRefresh of [true, false]) {
      await checkForExerciseUpdates(actionContext(), { forceRefresh })
      expect(tmcMock.checkExerciseUpdates).toHaveBeenCalledWith(
        "tmc",
        expect.objectContaining({ forceRefresh }),
      )
      expect(tmcMock.checkExerciseUpdates).toHaveBeenCalledWith(
        "mooc",
        expect.objectContaining({ forceRefresh }),
      )
    }
  })

  test("should return empty array when there are no updates", async function () {
    tmcMockValues.tmcExerciseUpdates = Ok({ updated: [], removed: [] })
    const result = await checkForExerciseUpdates(actionContext())
    expect(result.outdated).toEqual([])
  })

  test("should filter out unknown exercise ids", async function () {
    tmcMockValues.tmcExerciseUpdates = Ok({
      updated: [idOfTmcExercise(2), idOfTmcExercise(404)],
      removed: [],
    })
    const result = await checkForExerciseUpdates(actionContext())
    expect(result.outdated).toEqual([tmcOutdated])
  })

  test("should combine tmc and mooc updates across courses", async function () {
    userDataMockValues.getCourses = [
      ...userDataMockValues.getCourses,
      makeMoocKind(moocCourse) as LocalCourseData,
    ]
    tmcMockValues.moocExerciseUpdates = Ok({
      updated: [idOfMoocExercise("mooc-ex-1")],
      removed: [],
    })
    const result = await checkForExerciseUpdates(actionContext())
    expect(result.outdated).toEqual([tmcOutdated, moocOutdated])
  })

  test("does not call an exercise hidden until its chapter opens removed", async function () {
    const closed = moocCourseData({
      ...moocCourse,
      closedChapters: [
        {
          name: "Recursion",
          number: 3,
          opensAt: "2100-01-01T00:00:00Z",
          exercises: [moocCourseExercise({ id: "mooc-ex-2", name: "mooc_later" })],
        },
      ],
    })
    userDataMockValues.getCourses = [makeMoocKind(closed) as LocalCourseData]
    tmcMockValues.moocExerciseUpdates = Ok({
      updated: [],
      removed: [idOfMoocExercise("mooc-ex-2"), idOfMoocExercise("mooc-ex-3")],
    })
    const result = await checkForExerciseUpdates(actionContext())
    expect(result.removed).toEqual([idOfMoocExercise("mooc-ex-3")])
  })

  test("offers no update for an exercise of a chapter not unlocked yet", async function () {
    const locked = moocCourseData({
      ...moocCourse,
      exercises: [
        moocCourseExercise({
          id: "mooc-ex-1",
          name: "mooc_hello",
          chapter: { name: "Later", number: 2, lockingStatus: "NotUnlockedYet" },
        }),
      ],
    })
    userDataMockValues.getCourses = [makeMoocKind(locked) as LocalCourseData]
    tmcMockValues.moocExerciseUpdates = Ok({
      updated: [idOfMoocExercise("mooc-ex-1")],
      removed: [],
    })

    const result = await checkForExerciseUpdates(actionContext())

    expect(result.outdated).toEqual([])
  })

  test("should NOT discard mooc results when the tmc check fails", async function () {
    userDataMockValues.getCourses = [
      ...userDataMockValues.getCourses,
      makeMoocKind(moocCourse) as LocalCourseData,
    ]
    const error = new Error("tmc down")
    tmcMockValues.tmcExerciseUpdates = Err(error)
    tmcMockValues.moocExerciseUpdates = Ok({
      updated: [idOfMoocExercise("mooc-ex-1")],
      removed: [],
    })
    const result = await checkForExerciseUpdates(actionContext())
    expect(result.outdated).toEqual([moocOutdated])
    expect(result.failures).toEqual([{ backend: "tmc", error }])
  })

  test("should NOT discard tmc results when the mooc check fails", async function () {
    userDataMockValues.getCourses = [
      ...userDataMockValues.getCourses,
      makeMoocKind(moocCourse) as LocalCourseData,
    ]
    const error = new Error("mooc down")
    tmcMockValues.moocExerciseUpdates = Err(error)
    const result = await checkForExerciseUpdates(actionContext())
    expect(result.outdated).toEqual([tmcOutdated])
    expect(result.failures).toEqual([{ backend: "mooc", error }])
  })

  test("does not name a failed backend the user has no courses on", async function () {
    tmcMockValues.moocExerciseUpdates = Err(new Error("mooc down"))
    const result = await checkForExerciseUpdates(actionContext())
    expect(result).toEqual({ outdated: [tmcOutdated], removed: [], failures: [], unchecked: [] })
  })

  test("reports the exercises each backend no longer has", async function () {
    userDataMockValues.getCourses = [
      ...userDataMockValues.getCourses,
      makeMoocKind(moocCourse) as LocalCourseData,
    ]
    tmcMockValues.tmcExerciseUpdates = Ok({ updated: [], removed: [idOfTmcExercise(1)] })
    tmcMockValues.moocExerciseUpdates = Ok({ updated: [], removed: [idOfMoocExercise("gone")] })
    const result = await checkForExerciseUpdates(actionContext())
    expect(result.outdated).toEqual([])
    expect(result.removed).toEqual([idOfTmcExercise(1), idOfMoocExercise("gone")])
  })

  test("asks only the backends that hold some of the user's courses", async function () {
    const result = await checkForExerciseUpdates(actionContext())
    expect(result.outdated).toEqual([tmcOutdated])
    expect(tmcMock.checkExerciseUpdates).not.toHaveBeenCalledWith("mooc", expect.anything())
  })

  test("checks the backends at once", async function () {
    userDataMockValues.getCourses = [
      ...userDataMockValues.getCourses,
      makeMoocKind(moocCourse) as LocalCourseData,
    ]
    const started: string[] = []
    vi.mocked(tmcMock.checkExerciseUpdates).mockImplementation(async (backend) => {
      started.push(backend)
      await Promise.resolve()
      started.push(`${backend} done`)
      return Ok({ updated: [], removed: [] })
    })
    await checkForExerciseUpdates(actionContext())
    expect(started.slice(0, 2)).toEqual(["tmc", "mooc"])
  })
})

function refused(refusal: Error, courseId = "instance-uuid-1"): UncheckedCourse {
  return { courseId: idOfMoocCourse(courseId), refusal } as UncheckedCourse
}

suite("checkForExerciseUpdates with courses courses.mooc.fi refused", function () {
  const otherCourse: MoocLocalCourseData = moocCourseData({
    id: "instance-uuid-2",
    name: "mooc-java-course",
    title: "Mooc Java",
    availablePoints: 1,
    exercises: [moocCourseExercise({ id: "mooc-ex-2", name: "mooc_java" })],
  })
  const courses = [moocCourse, otherCourse].map((x) => makeMoocKind(x) as LocalCourseData)

  let tmcMock: Langs
  let tmcMockValues: TMCMockValues
  let replaceCourse: ReturnType<typeof vi.fn>

  function actionContext(): ReadyActionContext {
    const [userData, userDataValues] = createUserDataMock()
    userDataValues.getCourses = courses
    replaceCourse = vi.fn(async () => Ok.EMPTY)
    Object.assign(userData, {
      getCourse: (id: CourseIdentifier) => {
        const found = courses.find((x) =>
          CourseIdentifierNs.equals(LocalCourseDataNs.getCourseId(x), id),
        )
        return found ? Ok(found) : Err(new Error("not stored"))
      },
      replaceCourse,
    })
    return createMockActionContext({ startup: { langs: tmcMock, userData } })
  }

  beforeEach(function () {
    ;[tmcMock, tmcMockValues] = createTMCMock()
  })

  test("marks a deleted course lost and keeps the other course's results", async function () {
    tmcMockValues.moocExerciseUpdates = Ok({
      updated: [idOfMoocExercise("mooc-ex-2")],
      removed: [],
      uncheckedCourses: [refused(new NotFoundError("404"))],
    })

    const result = await checkForExerciseUpdates(actionContext())

    expect(result.outdated.map((x) => x.exerciseId)).toEqual([idOfMoocExercise("mooc-ex-2")])
    expect(result.unchecked).toEqual([idOfMoocCourse("instance-uuid-1")])
    expect(result.failures).toEqual([])
    expect(replaceCourse).toHaveBeenCalledExactlyOnceWith({
      kind: "mooc",
      data: { ...moocCourse, accessLoss: { reason: "notFound", checkedAt: expect.any(Number) } },
    })
    expect(tmcMock.getEnrolledMoocCourses).not.toHaveBeenCalled()
  })

  test("marks a course refused with an insufficient scope forbidden when the enrollments load", async function () {
    tmcMockValues.moocExerciseUpdates = Ok({
      updated: [],
      removed: [],
      uncheckedCourses: [refused(new InsufficientScopeError("403"))],
    })

    const result = await checkForExerciseUpdates(actionContext())

    expect(result.failures).toEqual([])
    expect(replaceCourse).toHaveBeenCalledExactlyOnceWith({
      kind: "mooc",
      data: { ...moocCourse, accessLoss: { reason: "forbidden", checkedAt: expect.any(Number) } },
    })
  })

  test("takes an insufficient scope for the session's when the enrollments do not load", async function () {
    tmcMockValues.getEnrolledMoocCourses = Err(new InsufficientScopeError("403"))
    tmcMockValues.moocExerciseUpdates = Ok({
      updated: [],
      removed: [],
      uncheckedCourses: [
        refused(new InsufficientScopeError("403")),
        refused(new NotFoundError("404"), "instance-uuid-2"),
      ],
    })

    const result = await checkForExerciseUpdates(actionContext())

    expect(result.failures).toEqual([
      { backend: "mooc", error: expect.any(InsufficientScopeError) },
    ])
    expect(replaceCourse).toHaveBeenCalledExactlyOnceWith({
      kind: "mooc",
      data: { ...otherCourse, accessLoss: { reason: "notFound", checkedAt: expect.any(Number) } },
    })
  })

  test("takes every course refused with an insufficient scope for the session's", async function () {
    tmcMockValues.moocExerciseUpdates = Ok({
      updated: [],
      removed: [],
      uncheckedCourses: [
        refused(new InsufficientScopeError("403")),
        refused(new InsufficientScopeError("403"), "instance-uuid-2"),
      ],
    })

    const result = await checkForExerciseUpdates(actionContext())

    expect(result.failures).toEqual([
      { backend: "mooc", error: expect.any(InsufficientScopeError) },
    ])
    expect(replaceCourse).not.toHaveBeenCalled()
    expect(tmcMock.getEnrolledMoocCourses).not.toHaveBeenCalled()
  })
})
