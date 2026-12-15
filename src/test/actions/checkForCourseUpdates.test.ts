import { Err, Ok } from "ts-results"
import { vi } from "vitest"

import type { LocalCourseData } from "../../../shared/lib"
import { CourseIdentifier } from "../../../shared/lib"
import { checkForCourseUpdates } from "../../actions/checkForCourseUpdates"
import { refreshLocalExercises } from "../../actions/refreshLocalExercises"
import type { ReadyActionContext, ReadyStartup } from "../../actions/types"
import { fetchMoocEnrollments, updateCourse } from "../../actions/updateCourse"
import type Dialog from "../../api/dialog"
import { LOST_COURSE_RECHECK_INTERVAL } from "../../config/constants"
import { moocLocalCourse, tmcLocalCourse } from "../fixtures/courses"
import { idOfTmcCourse } from "../fixtures/identifiers"
import { createMockActionContext } from "../mocks/actionContext"
import { createDialogMock } from "../mocks/dialog"

vi.mock("../../actions/updateCourse", () => ({
  updateCourse: vi.fn(async () => Ok({ isUpdated: true, warnings: [] })),
  fetchMoocEnrollments: vi.fn(async () => Ok(new Set(["listed"]))),
}))

// The course-update pass ends by rescanning the exercises on disk, which would otherwise
// drive real CLI calls.
vi.mock("../../actions/refreshLocalExercises", () => ({
  refreshLocalExercises: vi.fn(async () => Ok.EMPTY),
}))

const tmcCourse = (id: number, notifyAfter: number, newExercises: number[]): LocalCourseData =>
  tmcLocalCourse({
    id,
    name: `course-${id}`,
    title: `Course ${id}`,
    organization: "test",
    newExercises,
    notifyAfter,
  })

const lostTmcCourse = (id: number, checkedAt: number): LocalCourseData =>
  tmcLocalCourse({ id, name: `course-${id}`, accessLoss: { reason: "forbidden", checkedAt } })

const moocCourseWithId = (id: string): LocalCourseData => moocLocalCourse({ id, name: id })

function contextWithCourses(courses: LocalCourseData[]): [ReadyActionContext, Dialog] {
  const [dialog] = createDialogMock()
  const byId = new Map(courses.map((c) => [String(c.data.id), c]))
  return [
    {
      ...createMockActionContext({
        startup: {
          userData: {
            getCourses: () => courses,
            getCourse: (id: CourseIdentifier) => Ok(byId.get(CourseIdentifier.toString(id))),
          } as unknown as ReadyStartup["userData"],
        },
      }),
      dialog,
    },
    dialog,
  ]
}

suite("checkForCourseUpdates action", function () {
  beforeEach(function () {
    vi.mocked(updateCourse).mockReset()
    vi.mocked(updateCourse).mockResolvedValue(Ok({ isUpdated: true, warnings: [] }))
  })

  test("refreshes a course whose new-exercise reminder is postponed", async function () {
    const [actionContext] = contextWithCourses([tmcCourse(1, Date.now() + 60_000, [10])])

    await checkForCourseUpdates(actionContext)

    expect(updateCourse).toHaveBeenCalledTimes(1)
    expect(updateCourse).toHaveBeenCalledWith(actionContext, idOfTmcCourse(1), undefined)
  })

  test("leaves out a course refused recently only when asked to", async function () {
    const [actionContext] = contextWithCourses([
      lostTmcCourse(1, Date.now()),
      lostTmcCourse(2, Date.now() - LOST_COURSE_RECHECK_INTERVAL),
      tmcCourse(3, 0, []),
    ])

    await checkForCourseUpdates(actionContext, { skipsRecentlyLostCourses: true })
    expect(vi.mocked(updateCourse).mock.calls.map(([, id]) => id)).toEqual([
      idOfTmcCourse(2),
      idOfTmcCourse(3),
    ])

    vi.mocked(updateCourse).mockClear()
    await checkForCourseUpdates(actionContext)
    expect(updateCourse).toHaveBeenCalledTimes(3)
  })

  test("lists the mooc enrollments once for every mooc course", async function () {
    vi.mocked(fetchMoocEnrollments).mockClear()
    const [actionContext] = contextWithCourses([moocCourseWithId("a"), moocCourseWithId("b")])

    await checkForCourseUpdates(actionContext)

    expect(fetchMoocEnrollments).toHaveBeenCalledTimes(1)
    const enrollments = vi.mocked(updateCourse).mock.calls.map(([, , given]) => given)
    expect(enrollments).toHaveLength(2)
    expect(enrollments[0]?.unwrap()).toEqual(new Set(["listed"]))
    expect(enrollments[1]).toBe(enrollments[0])
  })

  test("rescans the exercises on disk once, however many courses were refreshed", async function () {
    // `updateCourse` does not rescan, so without this pass an exercise the backend
    // dropped keeps showing as open until something else happens to rescan.
    vi.mocked(refreshLocalExercises).mockClear()
    const [actionContext] = contextWithCourses([
      tmcCourse(1, Date.now() + 60_000, [10]),
      tmcCourse(2, Date.now() + 60_000, [20]),
    ])

    await checkForCourseUpdates(actionContext)

    expect(refreshLocalExercises).toHaveBeenCalledExactlyOnceWith(
      actionContext,
      undefined,
      undefined,
    )
  })

  test("names a rescan that fails as the pass's failure", async function () {
    vi.mocked(updateCourse).mockResolvedValue(Ok({ isUpdated: true, warnings: [] }))
    const error = new Error("tmc-langs crashed")
    vi.mocked(refreshLocalExercises).mockResolvedValueOnce(Err(error))
    const [actionContext] = contextWithCourses([tmcCourse(1, 0, [])])

    const result = await checkForCourseUpdates(actionContext)

    expect(result.unwrap().failure).toBe(error)
  })

  test("refreshes the other courses after one fails, and names the failure", async function () {
    vi.mocked(updateCourse).mockImplementation(async (_actionContext, id) =>
      CourseIdentifier.toString(id) === "1"
        ? Err(new Error("boom"))
        : Ok({ isUpdated: true, warnings: [] }),
    )
    const [actionContext, dialog] = contextWithCourses([tmcCourse(1, 0, []), tmcCourse(2, 0, [])])

    const result = await checkForCourseUpdates(actionContext)

    expect(updateCourse).toHaveBeenCalledTimes(2)
    expect(result.ok && result.val.failure?.message).toContain("course-1")
    expect(result.ok && result.val.courses.map((x) => x.data.id)).toEqual([1, 2])
    expect(dialog.reportError).not.toHaveBeenCalled()
  })

  // The cause's class carries the remedy, such as logging in again after a lost session.
  test("keeps the failing course's error as the failure's cause", async function () {
    const error = new Error("boom")
    vi.mocked(updateCourse).mockImplementation(async () => Err(error))
    const [actionContext] = contextWithCourses([tmcCourse(1, 0, [])])

    const result = await checkForCourseUpdates(actionContext)

    expect(result.ok && result.val.failure?.cause).toBe(error)
  })

  test("returns the courses as stored after the pass, and no failure", async function () {
    const [actionContext, dialog] = contextWithCourses([tmcCourse(1, 0, [10])])

    const result = await checkForCourseUpdates(actionContext)

    expect(result.ok && result.val).toEqual({
      courses: [tmcCourse(1, 0, [10])],
      aiPolicyChanges: [],
      failure: undefined,
      warnings: [],
    })
    expect(dialog.notification).not.toHaveBeenCalled()
  })

  test("fails for a requested course that is not stored", async function () {
    const [actionContext] = contextWithCourses([])
    actionContext.startup.userData.getCourse = (): Err<Error> => Err(new Error("no such course"))

    const result = await checkForCourseUpdates(actionContext, {
      courseId: idOfTmcCourse(9),
    })

    expect(result.err && result.val.message).toBe("no such course")
    expect(updateCourse).not.toHaveBeenCalled()
  })

  test("reports progress as each course finishes", async function () {
    const reported: [number, number][] = []
    const [actionContext] = contextWithCourses([tmcCourse(1, 0, []), tmcCourse(2, 0, [])])

    await checkForCourseUpdates(actionContext, {
      onProgress: (done, total) => {
        reported.push([done, total])
      },
    })

    expect(reported).toEqual([
      [0, 2],
      [1, 2],
      [2, 2],
    ])
  })
})
