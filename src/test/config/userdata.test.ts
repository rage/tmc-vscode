import { vi } from "vitest"

import { LocalCourseData, makeMoocKind, makeTmcKind } from "../../../shared/lib"
import { getExerciseIncludingClosedChapters, UserData } from "../../config/userdata"
import { CorruptStoredDataError } from "../../errors"
import Storage from "../../storage"
import type * as storage from "../../storage/data"
import { USER_DATA_KEY } from "../../storage/data"
import { moocCourseExercise, tmcCourseData, tmcCourseExercise } from "../fixtures/courses"
import {
  idOfMoocCourse,
  idOfMoocExercise,
  idOfTmcCourse,
  idOfTmcExercise,
} from "../fixtures/identifiers"
import { createMockContext } from "../mocks/vscode"

function tmcExercise(
  overrides: Partial<storage.TmcLocalCourseExercise> = {},
): storage.TmcLocalCourseExercise {
  return tmcCourseExercise({ name: "hello_world", ...overrides })
}

function moocExercise(
  overrides: Partial<storage.MoocLocalCourseExercise> = {},
): storage.MoocLocalCourseExercise {
  return moocCourseExercise({ id: "exercise-uuid-1", name: "mooc_hello", ...overrides })
}

function tmcCourse(
  overrides: Partial<storage.TmcLocalCourseData> = {},
): storage.TmcLocalCourseData {
  return tmcCourseData({
    id: 0,
    availablePoints: 2,
    description: "Python Course",
    exercises: [
      tmcExercise({ id: 1, name: "hello_world" }),
      tmcExercise({ id: 2, name: "other_world" }),
    ],
    name: "test-python-course",
    organization: "test",
    title: "The Python Course",
    ...overrides,
  })
}

function moocCourse(
  overrides: Partial<storage.MoocLocalCourseData> = {},
): storage.MoocLocalCourseData {
  return {
    id: "instance-uuid-1",
    name: "mooc-python-course",
    title: "Mooc Python",
    description: "Mooc description",
    organization: "mooc",
    aiPolicy: "not_set",
    exercises: [
      moocExercise({ id: "exercise-uuid-1", name: "mooc_hello" }),
      moocExercise({ id: "exercise-uuid-2", name: "mooc_other" }),
    ],
    availablePoints: 2,
    awardedPoints: 0,
    newExercises: [],
    notifyAfter: 0,
    ...overrides,
  }
}

function storedTmcCourse(userData: UserData, courseId: number): storage.TmcLocalCourseData {
  const course = userData.getCourse(makeTmcKind({ courseId })).unwrap()
  if (course.kind !== "tmc") {
    throw new Error(`Course ${courseId} is not a tmc course`)
  }
  return course.data
}

async function makeUserData(data: storage.UserData): Promise<[UserData, Storage]> {
  const context = createMockContext()
  const store = new Storage(context.globalState)
  await store.updateUserData(data)
  return [new UserData(store), store]
}

// `getPassed` must match identifiers by value, not by object identity.
suite("UserData passed-state (Bug 1 regression)", function () {
  test("getPassed returns true for a tmc exercise stored as passed", async function () {
    const [userData] = await makeUserData({
      courses: [tmcCourse({ exercises: [tmcExercise({ id: 1, passed: true })] })],
      mooc_courses: [],
    })
    // A freshly built identifier must still match — object identity would miss.
    expect(userData.getPassed(idOfTmcExercise(1))).toBe(true)
  })

  test("getPassed returns false for a tmc exercise not passed", async function () {
    const [userData] = await makeUserData({
      courses: [tmcCourse({ exercises: [tmcExercise({ id: 1, passed: false })] })],
      mooc_courses: [],
    })
    expect(userData.getPassed(idOfTmcExercise(1))).toBe(false)
  })

  test("getPassed returns true for a mooc exercise stored as passed", async function () {
    const [userData] = await makeUserData({
      courses: [],
      mooc_courses: [
        moocCourse({ exercises: [moocExercise({ id: "exercise-uuid-1", passed: true })] }),
      ],
    })
    expect(userData.getPassed(idOfMoocExercise("exercise-uuid-1"))).toBe(true)
  })

  test("getPassed does not collide across backends with identical string ids", async function () {
    // A tmc id 1 and a mooc id "1" both stringify to "1"; the lookup must not conflate them.
    const [userData] = await makeUserData({
      courses: [tmcCourse({ exercises: [tmcExercise({ id: 1, passed: true })] })],
      mooc_courses: [moocCourse({ exercises: [moocExercise({ id: "1", passed: false })] })],
    })
    expect(userData.getPassed(idOfTmcExercise(1))).toBe(true)
    expect(userData.getPassed(idOfMoocExercise("1"))).toBe(false)
  })

  test("replaceCourse flips passed-state on and off", async function () {
    const [userData] = await makeUserData({
      courses: [tmcCourse({ exercises: [tmcExercise({ id: 1, passed: false })] })],
      mooc_courses: [],
    })
    await userData.replaceCourse(
      makeTmcKind(tmcCourse({ exercises: [tmcExercise({ id: 1, passed: true })] })),
    )
    expect(userData.getPassed(idOfTmcExercise(1))).toBe(true)

    await userData.replaceCourse(
      makeTmcKind(tmcCourse({ exercises: [tmcExercise({ id: 1, passed: false })] })),
    )
    expect(userData.getPassed(idOfTmcExercise(1))).toBe(false)
  })

  test("passed-state survives a persistence round-trip", async function () {
    const [, store] = await makeUserData({
      courses: [tmcCourse({ exercises: [tmcExercise({ id: 1, passed: true })] })],
      mooc_courses: [],
    })
    // A second UserData built over the same storage must observe the passed flag.
    const reloaded = new UserData(store)
    expect(reloaded.getPassed(idOfTmcExercise(1))).toBe(true)
  })
})

// `clearFromNewExercises` must diff identifiers by value and persist a fully-cleared list.
suite("UserData clearFromNewExercises (Bug 2 regression)", function () {
  test("clears a subset of new tmc exercises and keeps the remainder", async function () {
    const [userData] = await makeUserData({
      courses: [tmcCourse({ newExercises: [2, 3, 4] })],
      mooc_courses: [],
    })
    await userData.clearFromNewExercises(idOfTmcCourse(0), [idOfTmcExercise(2)])
    expect(storedTmcCourse(userData, 0).newExercises).toEqual([3, 4])
  })

  test("clears all new tmc exercises and resets the notify timer", async function () {
    const [userData] = await makeUserData({
      courses: [tmcCourse({ newExercises: [2, 3, 4], notifyAfter: 1234 })],
      mooc_courses: [],
    })
    await userData.clearFromNewExercises(idOfTmcCourse(0), [
      idOfTmcExercise(2),
      idOfTmcExercise(3),
      idOfTmcExercise(4),
    ])
    const course = storedTmcCourse(userData, 0)
    expect(course.newExercises).toEqual([])
    expect(course.notifyAfter).toBe(0)
  })

  test("writes back cleared mooc exercises as string ids", async function () {
    const [userData] = await makeUserData({
      courses: [],
      mooc_courses: [moocCourse({ newExercises: ["a", "b", "c"] })],
    })
    await userData.clearFromNewExercises(idOfMoocCourse("instance-uuid-1"), [idOfMoocExercise("a")])
    const course = userData.getMoocCourses()[0]
    expect(course?.newExercises).toEqual(["b", "c"])
  })

  test("keeps the new exercises of a chapter not unlocked yet, which a download cannot clear", async function () {
    const [userData] = await makeUserData({
      courses: [],
      mooc_courses: [
        moocCourse({
          newExercises: ["a", "b"],
          exercises: [
            moocCourseExercise({ id: "a" }),
            moocCourseExercise({
              id: "b",
              chapter: { name: "Later", number: 2, lockingStatus: "NotUnlockedYet" },
            }),
          ],
        }),
      ],
    })
    expect(LocalCourseData.getNewExercises(userData.getCourses()[0]!)).toEqual([
      idOfMoocExercise("a"),
    ])

    await userData.clearFromNewExercises(idOfMoocCourse("instance-uuid-1"), [idOfMoocExercise("a")])

    expect(userData.getMoocCourses()[0]?.newExercises).toEqual(["b"])
  })

  test("leaves the new exercises of a chapter not unlocked yet unoffered", async function () {
    const [userData] = await makeUserData({
      courses: [],
      mooc_courses: [
        moocCourse({
          newExercises: ["a", "b"],
          exercises: [
            moocCourseExercise({ id: "a" }),
            moocCourseExercise({
              id: "b",
              chapter: { name: "Later", number: 2, lockingStatus: "NotUnlockedYet" },
            }),
          ],
        }),
      ],
    })

    await userData.setNewExercisesOffered(idOfMoocCourse("instance-uuid-1"))

    expect(userData.getMoocCourses()[0]?.offeredNewExercises).toEqual(["a"])
  })

  test("dismissing all keeps the new exercises of a chapter not unlocked yet", async function () {
    const [userData] = await makeUserData({
      courses: [],
      mooc_courses: [
        moocCourse({
          newExercises: ["a", "b"],
          notifyAfter: 1234,
          exercises: [
            moocCourseExercise({ id: "a" }),
            moocCourseExercise({
              id: "b",
              chapter: { name: "Later", number: 2, lockingStatus: "NotUnlockedYet" },
            }),
          ],
        }),
      ],
    })

    await userData.clearFromNewExercises(idOfMoocCourse("instance-uuid-1"))

    expect(userData.getMoocCourses()[0]?.newExercises).toEqual(["b"])
    expect(userData.getMoocCourses()[0]?.notifyAfter).toBe(0)
  })

  test("clears the whole list and notify timer when no ids are given", async function () {
    const [userData] = await makeUserData({
      courses: [tmcCourse({ newExercises: [2, 3, 4], notifyAfter: 1234 })],
      mooc_courses: [],
    })
    await userData.clearFromNewExercises(idOfTmcCourse(0))
    const course = storedTmcCourse(userData, 0)
    expect(course.newExercises).toEqual([])
    expect(course.notifyAfter).toBe(0)
  })
})

suite("UserData construction", function () {
  test("starts empty when storage has no user data", function () {
    const userData = new UserData(new Storage(createMockContext().globalState))
    expect(userData.getCourses()).toEqual([])
    expect(userData.getTmcCourses()).toEqual([])
    expect(userData.getMoocCourses()).toEqual([])
  })

  test("loads tmc and mooc courses from storage", async function () {
    const [userData] = await makeUserData({ courses: [tmcCourse()], mooc_courses: [moocCourse()] })
    expect(userData.getTmcCourses()).toHaveLength(1)
    expect(userData.getMoocCourses()).toHaveLength(1)
    const kinds = userData.getCourses().map((c) => c.kind)
    expect(kinds).toEqual(["tmc", "mooc"])
  })

  test("loads a mooc exercise stored with the retired hasModelSolution flag", async function () {
    const legacy = { ...moocExercise({ id: "exercise-uuid-1" }), hasModelSolution: true }
    const [userData] = await makeUserData({
      courses: [],
      mooc_courses: [moocCourse({ exercises: [legacy] })],
    })
    const stored = userData.getExercise(idOfMoocExercise("exercise-uuid-1"))
    expect(stored.ok).toBe(true)
  })
})

suite("UserData course add/get/update/delete", function () {
  test("adds a tmc course and reads it back by identifier and slug", async function () {
    const [userData] = await makeUserData({ courses: [], mooc_courses: [] })
    await userData.addCourse(makeTmcKind(tmcCourse({ id: 7, name: "algorithms" })))
    expect(userData.getCourse(idOfTmcCourse(7)).unwrap().data.name).toBe("algorithms")
    expect(userData.getCourseBySlug("tmc", "algorithms").unwrap().kind).toBe("tmc")
    expect(userData.getCourseBySlug("tmc", "algorithms").unwrap().data.id).toBe(7)
  })

  test("adds a mooc course and reads it back by identifier and slug", async function () {
    const [userData] = await makeUserData({ courses: [], mooc_courses: [] })
    await userData.addCourse(makeMoocKind(moocCourse({ id: "inst-9", name: "mooc-algo" })))
    expect(userData.getCourse(idOfMoocCourse("inst-9")).unwrap().data.name).toBe("mooc-algo")
    expect(userData.getCourseBySlug("mooc", "mooc-algo").unwrap().kind).toBe("mooc")
  })

  test("an added course's passed exercises read as passed", async function () {
    const [userData] = await makeUserData({ courses: [], mooc_courses: [] })
    await userData.addCourse(
      makeTmcKind(tmcCourse({ id: 7, exercises: [tmcExercise({ id: 1, passed: true })] })),
    )
    await userData.addCourse(
      makeMoocKind(
        moocCourse({ id: "inst-9", exercises: [moocExercise({ id: "m", passed: true })] }),
      ),
    )
    expect(userData.getPassed(idOfTmcExercise(1))).toBe(true)
    expect(userData.getPassed(idOfMoocExercise("m"))).toBe(true)
  })

  test("rejects adding a duplicate tmc course", async function () {
    const [userData] = await makeUserData({ courses: [tmcCourse({ id: 0 })], mooc_courses: [] })
    const result = await userData.addCourse(makeTmcKind(tmcCourse({ id: 0 })))
    expect(result.err).toBe(true)
  })

  test("rejects adding a duplicate mooc course", async function () {
    const [userData] = await makeUserData({
      courses: [],
      mooc_courses: [moocCourse({ id: "instance-uuid-1" })],
    })
    const result = await userData.addCourse(makeMoocKind(moocCourse({ id: "instance-uuid-1" })))
    expect(result.err).toBe(true)
  })

  test("finds a stored exercise and its course by id, within the id's backend", async function () {
    const [userData] = await makeUserData({
      courses: [tmcCourse({ id: 5, exercises: [tmcExercise({ id: 1, name: "ex" })] })],
      mooc_courses: [moocCourse({ id: "c", exercises: [moocExercise({ id: "1", name: "ex" })] })],
    })

    const mooc = userData.getExercise(idOfMoocExercise("1")).unwrap()
    expect(mooc.course.kind).toBe("mooc")
    expect(mooc.exercise.data.id).toBe("1")
    const tmc = userData.getExercise(idOfTmcExercise(1)).unwrap()
    expect(tmc.course.data.id).toBe(5)
    expect(userData.getExercise(idOfTmcExercise(2)).err).toBe(true)
  })

  test("finds a mooc exercise whose name is not its folder name", async function () {
    const [userData] = await makeUserData({
      courses: [],
      mooc_courses: [moocCourse({ exercises: [moocExercise({ id: "e1", name: "Exercise 1" })] })],
    })

    expect(userData.getExercise(idOfMoocExercise("e1")).unwrap().exercise.data.name).toBe(
      "Exercise 1",
    )
  })

  test("getCourse errs for a nonexistent course", async function () {
    const [userData] = await makeUserData({ courses: [], mooc_courses: [] })
    expect(userData.getCourse(idOfTmcCourse(123)).err).toBe(true)
    expect(userData.getCourse(idOfMoocCourse("nope")).err).toBe(true)
    expect(userData.getCourseBySlug("tmc", "nope").err).toBe(true)
    expect(userData.getCourseBySlug("mooc", "nope").err).toBe(true)
  })

  test("replaceCourse overwrites tmc course data", async function () {
    const [userData] = await makeUserData({ courses: [tmcCourse({ id: 0 })], mooc_courses: [] })
    await userData.replaceCourse(makeTmcKind(tmcCourse({ id: 0, title: "Renamed" })))
    expect(storedTmcCourse(userData, 0).title).toBe("Renamed")
  })

  test("replaceCourse errs for a course that does not exist", async function () {
    const [userData] = await makeUserData({ courses: [], mooc_courses: [] })
    const result = await userData.replaceCourse(makeTmcKind(tmcCourse({ id: 5 })))
    expect(result.err).toBe(true)
  })

  test("deleteCourse removes tmc and mooc courses", async function () {
    const [userData] = await makeUserData({
      courses: [tmcCourse({ id: 0 })],
      mooc_courses: [moocCourse({ id: "instance-uuid-1" })],
    })
    await userData.deleteCourse(idOfTmcCourse(0))
    await userData.deleteCourse(idOfMoocCourse("instance-uuid-1"))
    expect(userData.getTmcCourses()).toEqual([])
    expect(userData.getMoocCourses()).toEqual([])
  })

  test("setNewExerciseNotifyAfter names a course it cannot find", async function () {
    const [userData] = await makeUserData({ courses: [], mooc_courses: [] })
    const result = await userData.setNewExerciseNotifyAfter(idOfTmcCourse(5), 111)
    expect(result.err && result.val.message).toBe("Course data missing for 5")
  })

  test("setNewExerciseNotifyAfter updates the notify timer for both backends", async function () {
    const [userData] = await makeUserData({
      courses: [tmcCourse({ id: 0 })],
      mooc_courses: [moocCourse({ id: "instance-uuid-1" })],
    })
    await userData.setNewExerciseNotifyAfter(idOfTmcCourse(0), 111)
    await userData.setNewExerciseNotifyAfter(idOfMoocCourse("instance-uuid-1"), 222)
    expect(storedTmcCourse(userData, 0).notifyAfter).toBe(111)
    expect(userData.getMoocCourses()[0]?.notifyAfter).toBe(222)
  })
})

suite("UserData change announcements", function () {
  test("every write to the stored courses announces a change", async function () {
    const [userData] = await makeUserData({
      courses: [tmcCourse({ id: 0, newExercises: [2] })],
      mooc_courses: [],
    })
    const changed = vi.fn()
    userData.onDidChangeCourses(changed)

    await userData.setNewExerciseNotifyAfter(idOfTmcCourse(0), 111)
    await userData.clearFromNewExercises(idOfTmcCourse(0))
    await userData.setExerciseAsPassed(idOfTmcExercise(1))
    await userData.addCourse(makeMoocKind(moocCourse()))
    await userData.deleteCourse(idOfTmcCourse(0))

    expect(changed).toHaveBeenCalledTimes(5)
  })

  test("a write refused before it changes anything announces nothing", async function () {
    const [userData] = await makeUserData({ courses: [], mooc_courses: [] })
    const changed = vi.fn()
    userData.onDidChangeCourses(changed)

    await userData.clearFromNewExercises(idOfTmcCourse(0))

    expect(changed).not.toHaveBeenCalled()
  })
})

suite("UserData replaceCourse", function () {
  test("records genuinely new tmc exercises and replaces the exercise list", async function () {
    const [userData] = await makeUserData({
      courses: [
        tmcCourse({
          id: 0,
          newExercises: [],
          exercises: [tmcExercise({ id: 1 }), tmcExercise({ id: 2 })],
        }),
      ],
      mooc_courses: [],
    })
    const exercises = [
      tmcExercise({ id: 1 }),
      tmcExercise({ id: 2 }),
      tmcExercise({ id: 3, name: "new_one" }),
    ]
    await userData.replaceCourse(makeTmcKind(tmcCourse({ id: 0, exercises })))
    const course = storedTmcCourse(userData, 0)
    expect(course.exercises.map((x) => x.id)).toEqual([1, 2, 3])
    // id 3 is new relative to the previously stored [1, 2]
    expect(course.newExercises).toEqual([3])
  })

  test("records genuinely new mooc exercises", async function () {
    const [userData] = await makeUserData({
      courses: [],
      mooc_courses: [
        moocCourse({
          id: "instance-uuid-1",
          newExercises: [],
          exercises: [moocExercise({ id: "a" }), moocExercise({ id: "b" })],
        }),
      ],
    })
    const exercises = [
      moocExercise({ id: "a" }),
      moocExercise({ id: "b" }),
      moocExercise({ id: "c", name: "new_mooc" }),
    ]
    await userData.replaceCourse(makeMoocKind(moocCourse({ id: "instance-uuid-1", exercises })))
    const course = userData.getMoocCourses()[0]
    expect(course?.exercises.map((x) => x.id)).toEqual(["a", "b", "c"])
    expect(course?.newExercises).toEqual(["c"])
  })

  test("keeps new exercises still listed and drops ones that are gone", async function () {
    const [userData] = await makeUserData({
      courses: [tmcCourse({ id: 0, newExercises: [2, 3], exercises: [tmcExercise({ id: 1 })] })],
      mooc_courses: [],
    })
    await userData.replaceCourse(
      makeTmcKind(tmcCourse({ id: 0, newExercises: [], exercises: [tmcExercise({ id: 1 })] })),
    )
    await userData.replaceCourse(
      makeTmcKind(
        tmcCourse({ id: 0, exercises: [tmcExercise({ id: 1 }), tmcExercise({ id: 2 })] }),
      ),
    )
    expect(storedTmcCourse(userData, 0).newExercises).toEqual([2])
  })

  test("when a chapter opens, only its exercises never seen open are new", async function () {
    const [userData] = await makeUserData({
      courses: [],
      mooc_courses: [
        moocCourse({
          id: "instance-uuid-1",
          exercises: [moocExercise({ id: "a" })],
          closedChapters: [
            {
              name: "Recursion",
              number: 3,
              opensAt: "2100-01-01T00:00:00Z",
              exercises: [
                moocExercise({ id: "seen", name: "recursion" }),
                moocExercise({ id: "unseen", name: "" }),
              ],
            },
          ],
        }),
      ],
    })
    await userData.replaceCourse(
      makeMoocKind(
        moocCourse({
          id: "instance-uuid-1",
          exercises: [
            moocExercise({ id: "a" }),
            moocExercise({ id: "seen", name: "recursion" }),
            moocExercise({ id: "unseen", name: "added_while_closed" }),
          ],
        }),
      ),
    )
    expect(userData.getMoocCourses()[0]?.newExercises).toEqual(["unseen"])
  })

  test("lists an exercise once when it was already new but not yet stored", async function () {
    const [userData] = await makeUserData({
      courses: [tmcCourse({ id: 0, newExercises: [3], exercises: [tmcExercise({ id: 1 })] })],
      mooc_courses: [
        moocCourse({
          id: "instance-uuid-1",
          newExercises: ["c"],
          exercises: [moocExercise({ id: "a" })],
        }),
      ],
    })
    await userData.replaceCourse(
      makeTmcKind(
        tmcCourse({
          id: 0,
          exercises: [tmcExercise({ id: 1 }), tmcExercise({ id: 3, name: "new_one" })],
        }),
      ),
    )
    await userData.replaceCourse(
      makeMoocKind(
        moocCourse({
          id: "instance-uuid-1",
          exercises: [moocExercise({ id: "a" }), moocExercise({ id: "c", name: "new_mooc" })],
        }),
      ),
    )
    expect(storedTmcCourse(userData, 0).newExercises).toEqual([3])
    expect(userData.getMoocCourses()[0]?.newExercises).toEqual(["c"])
  })

  test("an arriving exercise ends a postponed reminder; a refresh without one keeps it", async function () {
    const later = Date.now() + 60_000
    const [userData] = await makeUserData({
      courses: [tmcCourse({ id: 0, notifyAfter: later, exercises: [tmcExercise({ id: 1 })] })],
      mooc_courses: [],
    })

    await userData.replaceCourse(
      makeTmcKind(tmcCourse({ id: 0, notifyAfter: 0, exercises: [tmcExercise({ id: 1 })] })),
    )
    expect(storedTmcCourse(userData, 0).notifyAfter).toBe(later)

    await userData.replaceCourse(
      makeTmcKind(
        tmcCourse({ id: 0, exercises: [tmcExercise({ id: 1 }), tmcExercise({ id: 2 })] }),
      ),
    )
    expect(storedTmcCourse(userData, 0).notifyAfter).toBe(0)
  })

  test("remembers which new exercises were offered while they stay new", async function () {
    const [userData] = await makeUserData({
      courses: [
        tmcCourse({
          id: 0,
          newExercises: [2, 3],
          exercises: [tmcExercise({ id: 2 }), tmcExercise({ id: 3 })],
        }),
      ],
      mooc_courses: [],
    })
    await userData.setNewExercisesOffered(makeTmcKind({ courseId: 0 }))
    expect(storedTmcCourse(userData, 0).offeredNewExercises).toEqual([2, 3])

    await userData.replaceCourse(
      makeTmcKind(tmcCourse({ id: 0, exercises: [tmcExercise({ id: 3 })] })),
    )
    expect(storedTmcCourse(userData, 0).offeredNewExercises).toEqual([3])

    await userData.postponeNewExercises(makeTmcKind({ courseId: 0 }), 123)
    expect(storedTmcCourse(userData, 0)).toMatchObject({
      offeredNewExercises: [],
      notifyAfter: 123,
    })
  })

  test("writes once and announces the replaced course", async function () {
    const [userData, store] = await makeUserData({
      courses: [tmcCourse({ id: 0 })],
      mooc_courses: [],
    })
    const updateUserData = vi.spyOn(store, "updateUserData")
    const changed = vi.fn()
    userData.onDidChangeCourses(changed)

    await userData.replaceCourse(makeTmcKind(tmcCourse({ id: 0, title: "Renamed" })))

    expect(updateUserData).toHaveBeenCalledOnce()
    expect(changed).toHaveBeenCalledExactlyOnceWith(makeTmcKind({ courseId: 0 }))
  })
})

suite("UserData mixed-backend isolation", function () {
  test("tmc and mooc courses with the same numeric-looking id do not collide", async function () {
    const [userData] = await makeUserData({
      courses: [tmcCourse({ id: 1, name: "tmc-course" })],
      mooc_courses: [moocCourse({ id: "1", name: "mooc-course" })],
    })
    expect(userData.getCourse(idOfTmcCourse(1)).unwrap().data.name).toBe("tmc-course")
    expect(userData.getCourse(idOfMoocCourse("1")).unwrap().data.name).toBe("mooc-course")
    // Deleting the tmc course must leave the mooc course untouched.
    await userData.deleteCourse(idOfTmcCourse(1))
    expect(userData.getTmcCourses()).toEqual([])
    expect(userData.getMoocCourses()).toHaveLength(1)
  })
})

suite("UserData persistence round-trip", function () {
  test("added courses are written to storage and reloadable", async function () {
    const store = new Storage(createMockContext().globalState)
    const userData = new UserData(store)
    expect(
      (await userData.addCourse(makeTmcKind(tmcCourse({ id: 4, name: "persisted-tmc" })))).ok,
    ).toBe(true)
    expect(
      (await userData.addCourse(makeMoocKind(moocCourse({ id: "inst-4", name: "persisted-mooc" }))))
        .ok,
    ).toBe(true)

    const persisted = store.getUserData()
    expect(persisted?.courses.map((c) => c.id)).toEqual([4])
    expect(persisted?.mooc_courses.map((c) => c.id)).toEqual(["inst-4"])

    const reloaded = new UserData(store)
    expect(reloaded.getCourse(idOfTmcCourse(4)).unwrap().data.name).toBe("persisted-tmc")
    expect(reloaded.getCourse(idOfMoocCourse("inst-4")).unwrap().data.name).toBe("persisted-mooc")
  })
})

/** A tmc course and a mooc course that share the slug `shared-slug`. */
async function collidingCourses(): Promise<UserData> {
  const [userData] = await makeUserData({
    courses: [
      tmcCourse({
        id: 11,
        name: "shared-slug",
        exercises: [tmcExercise({ id: 101, name: "tmc_only" })],
      }),
    ],
    mooc_courses: [
      moocCourse({
        id: "inst-11",
        name: "shared-slug",
        exercises: [moocExercise({ id: "mooc-ex-uuid", name: "mooc_only" })],
      }),
    ],
  })
  return userData
}

// By-slug lookups are qualified by backend, so a mooc course sharing a slug with a tmc
// course stays reachable.
suite("UserData slug collision across backends (Bug 3 regression)", function () {
  test("resolves the slug-colliding course itself per backend", async function () {
    const userData = await collidingCourses()
    expect(userData.getCourseBySlug("mooc", "shared-slug").unwrap().data.id).toBe("inst-11")
    expect(userData.getCourseBySlug("tmc", "shared-slug").unwrap().data.id).toBe(11)
  })
})

// `getPassed` answers from a set that a single-exercise write must update, and a rejected
// write must not read back as a success.
suite("UserData setExerciseAsPassed", function () {
  test("a passed tmc exercise reads back as passed from memory and from storage", async function () {
    const [userData, store] = await makeUserData({
      courses: [tmcCourse({ exercises: [tmcExercise({ id: 1, name: "hello_world" })] })],
      mooc_courses: [],
    })
    const result = await userData.setExerciseAsPassed(idOfTmcExercise(1))
    expect(result.ok).toBe(true)
    expect(userData.getPassed(idOfTmcExercise(1))).toBe(true)
    expect(store.getUserData()?.courses[0]?.exercises[0]?.passed).toBe(true)
  })

  test("a passed mooc exercise reads back as passed from memory and from storage", async function () {
    const [userData, store] = await makeUserData({
      courses: [],
      mooc_courses: [
        moocCourse({ exercises: [moocExercise({ id: "exercise-uuid-1", name: "mooc_hello" })] }),
      ],
    })
    const result = await userData.setExerciseAsPassed(idOfMoocExercise("exercise-uuid-1"))
    expect(result.ok).toBe(true)
    expect(userData.getPassed(idOfMoocExercise("exercise-uuid-1"))).toBe(true)
    expect(store.getUserData()?.mooc_courses[0]?.exercises[0]?.passed).toBe(true)
  })

  test("does not reach across backends for the same raw id", async function () {
    const [userData] = await makeUserData({
      courses: [tmcCourse({ id: 11, exercises: [tmcExercise({ id: 1, name: "ex" })] })],
      mooc_courses: [moocCourse({ id: "inst-11", exercises: [moocExercise({ id: "1" })] })],
    })
    await userData.setExerciseAsPassed(idOfMoocExercise("1"))
    expect(userData.getPassed(idOfMoocExercise("1"))).toBe(true)
    expect(userData.getPassed(idOfTmcExercise(1))).toBe(false)
  })

  test("errs when the exercise is not in the catalogue", async function () {
    const [userData] = await makeUserData({ courses: [tmcCourse()], mooc_courses: [] })
    const result = await userData.setExerciseAsPassed(idOfTmcExercise(999))
    expect(result.err).toBe(true)
  })
})

async function withPassedExercise(): ReturnType<typeof makeUserData> {
  return makeUserData({
    courses: [],
    mooc_courses: [
      moocCourse({
        exercises: [moocExercise({ id: "exercise-uuid-1", name: "mooc_hello", passed: true })],
      }),
    ],
  })
}

suite("UserData setMoocExerciseStanding", function () {
  test("records the backend's standing and points in memory and in storage", async function () {
    const [userData, store] = await withPassedExercise()
    const result = await userData.setMoocExerciseStanding(
      idOfMoocExercise("exercise-uuid-1"),
      { passed: false, outOfTries: true },
      2,
    )
    expect(result.ok).toBe(true)
    expect(userData.getPassed(idOfMoocExercise("exercise-uuid-1"))).toBe(false)
    expect(store.getUserData()?.mooc_courses[0]?.exercises[0]).toMatchObject({
      passed: false,
      outOfTries: true,
      awardedPoints: 2,
    })
  })

  test("records the tries a grading reports, and forgets a limit the backend dropped", async function () {
    const [userData, store] = await withPassedExercise()
    const id = idOfMoocExercise("exercise-uuid-1")
    await userData.setMoocExerciseStanding(
      id,
      { passed: false, outOfTries: false, maxTries: 3, triesLeft: 1 },
      0,
    )
    expect(store.getUserData()?.mooc_courses[0]?.exercises[0]).toMatchObject({
      maxTries: 3,
      triesLeft: 1,
    })
    await userData.setMoocExerciseStanding(id, { passed: false, outOfTries: false }, 0)
    expect(store.getUserData()?.mooc_courses[0]?.exercises[0]).not.toHaveProperty("triesLeft")
  })

  test("errs when the exercise is not in the catalogue", async function () {
    const [userData] = await withPassedExercise()
    const result = await userData.setMoocExerciseStanding(
      idOfMoocExercise("no_such"),
      { passed: true, outOfTries: false },
      1,
    )
    expect(result.err).toBe(true)
  })
})

suite("UserData concurrent writes", function () {
  test("chains overlapping writes instead of letting them interleave", async function () {
    const [userData, store] = await makeUserData({
      courses: [tmcCourse({ id: 0 })],
      mooc_courses: [],
    })
    const events: string[] = []
    let writeCount = 0
    vi.spyOn(store, "updateUserData").mockImplementation(async () => {
      const write = ++writeCount
      events.push(`start${write}`)
      // The first write is slower, so an unserialized second one would finish inside it.
      await new Promise((resolve) => {
        setTimeout(resolve, write === 1 ? 10 : 0)
      })
      events.push(`end${write}`)
    })

    await Promise.all([
      userData.setNewExerciseNotifyAfter(idOfTmcCourse(0), 111),
      userData.setNewExerciseNotifyAfter(idOfTmcCourse(0), 222),
    ])

    expect(events).toEqual(["start1", "end1", "start2", "end2"])
  })

  afterEach(function () {
    vi.restoreAllMocks()
  })
})

suite("UserData wipe", function () {
  test("forgets every course in memory as well as in storage", async function () {
    const [userData, store] = await makeUserData({
      courses: [tmcCourse({ exercises: [tmcExercise({ id: 1, passed: true })] })],
      mooc_courses: [moocCourse()],
    })

    expect((await userData.wipeDataFromStorage()).ok).toBe(true)

    expect(userData.getCourses()).toEqual([])
    expect(userData.getPassed(idOfTmcExercise(1))).toBe(false)
    expect(store.getUserData()).toBeUndefined()
  })

  test("is not undone by a write queued before it", async function () {
    const [userData, store] = await makeUserData({
      courses: [tmcCourse({ id: 0 })],
      mooc_courses: [],
    })
    const updateUserData = store.updateUserData.bind(store)
    vi.spyOn(store, "updateUserData").mockImplementation(async (data) => {
      await new Promise((resolve) => {
        setTimeout(resolve, 10)
      })
      await updateUserData(data)
    })

    const queued = userData.setNewExerciseNotifyAfter(idOfTmcCourse(0), 111)
    await userData.wipeDataFromStorage()
    await queued

    expect(store.getUserData()).toBeUndefined()
  })

  afterEach(function () {
    vi.restoreAllMocks()
  })
})

/** A `UserData` whose every persistence write rejects. */
async function withFailingWrites(
  data: storage.UserData,
): Promise<[UserData, ReturnType<typeof vi.fn>]> {
  const [userData, store] = await makeUserData(data)
  const updateUserData = vi.fn(async () => {
    throw new Error("globalState is full")
  })
  vi.spyOn(store, "updateUserData").mockImplementation(updateUserData)
  return [userData, updateUserData]
}

suite("UserData write failures", function () {
  test("addCourse reports the failed write instead of appearing to succeed", async function () {
    const [userData, updateUserData] = await withFailingWrites({ courses: [], mooc_courses: [] })
    const result = await userData.addCourse(makeTmcKind(tmcCourse({ id: 7 })))
    expect(updateUserData).toHaveBeenCalledOnce()
    expect(result.err).toBe(true)
  })

  test("deleteCourse reports the failed write", async function () {
    const [userData] = await withFailingWrites({
      courses: [tmcCourse({ id: 0 })],
      mooc_courses: [],
    })
    const result = await userData.deleteCourse(idOfTmcCourse(0))
    expect(result.err).toBe(true)
  })

  test("replaceCourse reports the failed write", async function () {
    const [userData] = await withFailingWrites({
      courses: [tmcCourse({ id: 0 })],
      mooc_courses: [],
    })
    const result = await userData.replaceCourse(makeTmcKind(tmcCourse({ id: 0, title: "New" })))
    expect(result.err).toBe(true)
  })

  test("setExerciseAsPassed reports the failed write", async function () {
    const [userData] = await withFailingWrites({
      courses: [tmcCourse({ exercises: [tmcExercise({ id: 1, name: "hello_world" })] })],
      mooc_courses: [],
    })
    const result = await userData.setExerciseAsPassed(idOfTmcExercise(1))
    expect(result.err).toBe(true)
  })

  test("setNewExerciseNotifyAfter reports the failed write", async function () {
    const [userData] = await withFailingWrites({
      courses: [tmcCourse({ id: 0 })],
      mooc_courses: [],
    })
    const result = await userData.setNewExerciseNotifyAfter(idOfTmcCourse(0), 111)
    expect(result.err).toBe(true)
  })

  test("clearFromNewExercises reports the failed write", async function () {
    const [userData] = await withFailingWrites({
      courses: [tmcCourse({ id: 0, newExercises: [2] })],
      mooc_courses: [],
    })
    const result = await userData.clearFromNewExercises(idOfTmcCourse(0))
    expect(result.err).toBe(true)
  })
})

suite("UserData construction over unreadable storage", function () {
  test("lets the corrupt-data error through so activation can degrade", function () {
    const context = createMockContext()
    context.globalState.update(USER_DATA_KEY, { courses: "not an array" })
    expect(() => new UserData(new Storage(context.globalState))).toThrow(CorruptStoredDataError)
  })
})

suite("getExerciseIncludingClosedChapters", function () {
  test("finds an exercise of a chapter not open yet that the course no longer lists", async function () {
    const hidden = moocExercise({ id: "exercise-uuid-3", name: "mooc_hidden" })
    const [userData] = await makeUserData({
      courses: [],
      mooc_courses: [
        moocCourse({
          closedChapters: [
            { name: "Recursion", number: 3, opensAt: "2100-01-01T00:00:00Z", exercises: [hidden] },
          ],
        }),
      ],
    })
    const id = idOfMoocExercise("exercise-uuid-3")

    expect(userData.getExercise(id).err).toBe(true)
    expect(getExerciseIncludingClosedChapters(userData, id).unwrap().exercise.data.name).toBe(
      "mooc_hidden",
    )
    expect(getExerciseIncludingClosedChapters(userData, idOfMoocExercise("missing")).err).toBe(true)
  })
})

suite("UserData across windows", function () {
  test("a write keeps a course another window added and drops one it removed", async function () {
    const [first, store] = await makeUserData({
      courses: [tmcCourse({ id: 1, name: "kept" }), tmcCourse({ id: 2, name: "removed" })],
      mooc_courses: [],
    })
    const second = new UserData(store)

    await second.addCourse(makeMoocKind(moocCourse({ id: "added-elsewhere" })))
    await second.deleteCourse(idOfTmcCourse(2))
    await first.addCourse(makeTmcKind(tmcCourse({ id: 3, name: "mine" })))

    const ids = first.getCourses().map((course) => LocalCourseData.getCourseId(course))
    expect(ids).toEqual([idOfTmcCourse(1), idOfTmcCourse(3), idOfMoocCourse("added-elsewhere")])
    expect(store.getUserData()?.mooc_courses.map((course) => course.id)).toEqual([
      "added-elsewhere",
    ])
  })

  test("coming to the foreground takes in another window's refreshed course", async function () {
    const [first, store] = await makeUserData({
      courses: [tmcCourse({ id: 1, title: "Old title" })],
      mooc_courses: [],
    })
    const second = new UserData(store)
    await second.replaceCourse(makeTmcKind(tmcCourse({ id: 1, title: "New title" })))

    await first.reloadFromStorage()

    expect(first.getCourse(idOfTmcCourse(1)).unwrap().data.title).toBe("New title")
  })
})
