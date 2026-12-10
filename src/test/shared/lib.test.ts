import { z } from "zod"

import type { LocalCourseData, LocalCourseExercise } from "../../../shared/lib"
import {
  CourseIdentifier,
  EnumSchema,
  exerciseMenuActions,
  exerciseMenuContext,
  menuContextKey,
  partMenuContext,
  exerciseMaterialUrl,
  ExerciseIdentifier,
  LocalCourseData as LCD,
  LocalCourseExercise as LCE,
  makeMoocKind,
  makeTmcKind,
  match,
  partition,
} from "../../../shared/lib"
import {
  idOfMoocCourse,
  idOfMoocExercise,
  idOfTmcCourse,
  idOfTmcExercise,
} from "../fixtures/identifiers"

suite("EnumSchema", function () {
  test("accepts exactly the tmc and mooc kinds", function () {
    const schema = EnumSchema(z.object({ courseId: z.number() }), z.object({ id: z.string() }))
    const samples = {
      tmc: { kind: "tmc", data: { courseId: 1 } },
      mooc: { kind: "mooc", data: { id: "uuid" } },
    }

    expect(schema.safeParse(samples.tmc).success).toBe(true)
    expect(schema.safeParse(samples.mooc).success).toBe(true)
    expect(schema.safeParse({ kind: "other", data: {} }).success).toBe(false)
  })
})

suite("exerciseMaterialUrl", function () {
  test("points at the exercise's block on its page, replacing any anchor", function () {
    expect(exerciseMaterialUrl({ id: "ex-1", pageUrl: "https://c.fi/org/o/courses/c/page" })).toBe(
      "https://c.fi/org/o/courses/c/page#ex-1",
    )
    expect(exerciseMaterialUrl({ id: "ex-1", pageUrl: "https://c.fi/page#old" })).toBe(
      "https://c.fi/page#ex-1",
    )
  })

  test("is nothing without a page, and the page itself when it is not a URL", function () {
    expect(exerciseMaterialUrl({ id: "ex-1" })).toBeUndefined()
    expect(exerciseMaterialUrl({ id: "ex-1", pageUrl: "not a url" })).toBe("not a url")
  })
})

suite("CourseIdentifier", function () {
  test("toString recovers the original id for both backends", function () {
    expect(CourseIdentifier.toString(idOfTmcCourse(42))).toBe("42")
    expect(CourseIdentifier.toString(idOfMoocCourse("course-uuid"))).toBe("course-uuid")
  })

  test("key and equals tell a tmc and a mooc course with the same id apart", function () {
    const tmc = idOfTmcCourse(1)
    const mooc = idOfMoocCourse("1")

    expect(CourseIdentifier.key(tmc)).not.toBe(CourseIdentifier.key(mooc))
    expect(CourseIdentifier.equals(tmc, mooc)).toBe(false)
    expect(CourseIdentifier.equals(tmc, idOfTmcCourse(1))).toBe(true)
  })
})

suite("ExerciseIdentifier", function () {
  test("toString recovers the original id", function () {
    expect(ExerciseIdentifier.toString(idOfTmcExercise(7))).toBe("7")
    expect(ExerciseIdentifier.toString(idOfMoocExercise("ex-uuid"))).toBe("ex-uuid")
  })

  test("key tells a tmc and a mooc exercise with the same id apart", function () {
    const tmc = idOfTmcExercise(1)
    const mooc = idOfMoocExercise("1")

    expect(ExerciseIdentifier.key(tmc)).not.toBe(ExerciseIdentifier.key(mooc))
    expect(ExerciseIdentifier.key(mooc)).toBe(ExerciseIdentifier.key(idOfMoocExercise("1")))
  })

  test("template-stringing the identifier object is the wrong way to key it", function () {
    // `${id}` on a tagged-union identifier collapses to "[object Object]", so every id would
    // look identical; toString is the only correct key.
    const id = idOfTmcExercise(5)
    expect(`${id}`).toBe("[object Object]")
    expect(ExerciseIdentifier.toString(id)).toBe("5")
    expect(ExerciseIdentifier.toString(idOfTmcExercise(6))).not.toBe(
      ExerciseIdentifier.toString(id),
    )
  })
})

suite("partition", function () {
  test("splits values by backend, keeping their order", function () {
    const ids = [
      idOfMoocExercise("b"),
      idOfTmcExercise(2),
      idOfMoocExercise("a"),
      idOfTmcExercise(1),
    ]

    expect(partition(ids)).toEqual({
      tmc: [{ tmcExerciseId: 2 }, { tmcExerciseId: 1 }],
      mooc: [{ moocExerciseId: "b" }, { moocExerciseId: "a" }],
    })
  })
})

suite("match helpers", function () {
  test("match dispatches on the tagged-union kind", function () {
    expect(
      match(
        makeTmcKind({ a: 1 }),
        (x) => `tmc:${x.a}`,
        (x: { b: string }) => `mooc:${x.b}`,
      ),
    ).toBe("tmc:1")
    expect(
      match(
        makeMoocKind({ b: "x" }),
        (x: { a: number }) => `tmc:${x.a}`,
        (x) => `mooc:${x.b}`,
      ),
    ).toBe("mooc:x")
  })
})

suite("LocalCourseExercise / LocalCourseData namespaces", function () {
  const tmcExercise: LocalCourseExercise = makeTmcKind({
    id: 3,
    availablePoints: 1,
    awardedPoints: 0,
    name: "ex3",
    deadline: null,
    passed: false,
    softDeadline: null,
  })
  const moocExercise: LocalCourseExercise = makeMoocKind({
    id: "ex-uuid",
    availablePoints: 1,
    awardedPoints: 0,
    name: "mooc-ex",
    deadline: null,
    passed: false,
    softDeadline: null,
  })

  test("LocalCourseExercise.getId builds a matching ExerciseIdentifier", function () {
    expect(LCE.getId(tmcExercise)).toEqual(idOfTmcExercise(3))
    expect(LCE.getId(moocExercise)).toEqual(idOfMoocExercise("ex-uuid"))
    expect(LCE.getSlug(tmcExercise)).toBe("ex3")
    expect(LCE.getSlug(moocExercise)).toBe("mooc-ex")
  })

  test("LocalCourseData.getCourseId uses the course id for both backends", function () {
    const tmcCourse = makeTmcKind({ id: 9 }) as unknown as LocalCourseData
    const moocCourse = makeMoocKind({
      id: "course-uuid",
    }) as unknown as LocalCourseData
    expect(LCD.getCourseId(tmcCourse)).toEqual(idOfTmcCourse(9))
    // mooc has no instance concept; getCourseId keys on the sole course id
    expect(LCD.getCourseId(moocCourse)).toEqual(idOfMoocCourse("course-uuid"))
  })

  test("LocalCourseData splits the slug from the title on both backends", function () {
    const tmcCourse = makeTmcKind({
      name: "tmc-slug",
      title: "TMC Course",
    }) as unknown as LocalCourseData
    const moocCourse = makeMoocKind({
      name: "mooc-slug",
      title: "Mooc Course",
    }) as unknown as LocalCourseData
    expect(LCD.getCourseName(tmcCourse)).toBe("tmc-slug")
    expect(LCD.getCourseName(moocCourse)).toBe("mooc-slug")
    expect(LCD.getCourseTitle(tmcCourse)).toBe("TMC Course")
    expect(LCD.getCourseTitle(moocCourse)).toBe("Mooc Course")
  })

  test("LocalCourseData.getNewExercises maps ids to identifiers", function () {
    const tmcCourse = makeTmcKind({ newExercises: [1, 2] }) as unknown as LocalCourseData
    const moocCourse = makeMoocKind({
      newExercises: ["a", "b"],
      exercises: [],
    }) as unknown as LocalCourseData
    expect(LCD.getNewExercises(tmcCourse)).toEqual([idOfTmcExercise(1), idOfTmcExercise(2)])
    expect(LCD.getNewExercises(moocCourse)).toEqual([idOfMoocExercise("a"), idOfMoocExercise("b")])
  })

  test("LocalCourseData.getNewExercises leaves out the ones in a chapter not unlocked yet", function () {
    const locked = {
      id: "b",
      chapter: { name: "Later", number: 2, lockingStatus: "NotUnlockedYet" },
    }
    const course = makeMoocKind({
      newExercises: ["a", "b"],
      exercises: [{ id: "a" }, locked],
    }) as unknown as LocalCourseData
    expect(LCD.getNewExercises(course)).toEqual([idOfMoocExercise("a")])
  })
})

suite("the sidebar's context menus", function () {
  const BASE = {
    isLoggedIn: true,
    isOnDisk: true,
    isInWorkspace: true,
    isRemoved: false,
    isDownloading: false,
    isSubmitRefused: false,
    isOutOfTries: false,
    isPassed: false,
    isPython: false,
    hasMaterialUrl: true,
    hasModelSolution: false,
  }

  test("an open exercise on disk offers everything that works, in menu order", function () {
    expect(exerciseMenuActions(BASE)).toEqual([
      "open",
      "runTests",
      "submit",
      "showResults",
      "submissionHistory",
      "submissionSize",
      "exercisePage",
      "getHelp",
      "revealInExplorer",
      "revealInOS",
      "copyLink",
      "reset",
    ])
  })

  test("an exercise not downloaded offers Download, and no file action", function () {
    const actions = exerciseMenuActions({ ...BASE, isOnDisk: false })

    expect(actions).toEqual(["open", "exercisePage", "copyLink", "download"])
  })

  test("a refused submission hides Submit and Get Help only", function () {
    const actions = exerciseMenuActions({ ...BASE, isSubmitRefused: true })

    expect(actions).not.toContain("submit")
    expect(actions).not.toContain("getHelp")
    expect(actions).toContain("showResults")
    expect(actions).toContain("reset")
  })

  test("out of tries hides Reset; a passed exercise hides Get Help", function () {
    expect(exerciseMenuActions({ ...BASE, isOutOfTries: true })).not.toContain("reset")
    expect(exerciseMenuActions({ ...BASE, isPassed: true })).not.toContain("getHelp")
  })

  test("a removed exercise keeps its files' actions and loses what needs the backend", function () {
    expect(exerciseMenuActions({ ...BASE, isRemoved: true, hasMaterialUrl: false })).toEqual([
      "runTests",
      "submissionSize",
      "revealInExplorer",
      "revealInOS",
    ])
  })

  test("logged out hides what needs the backend", function () {
    const actions = exerciseMenuActions({ ...BASE, isLoggedIn: false })

    expect(actions).toEqual([
      "open",
      "runTests",
      "submissionSize",
      "exercisePage",
      "revealInExplorer",
      "revealInOS",
      "copyLink",
    ])
  })

  test("Reveal in Explorer View needs the folder in this window's workspace", function () {
    const actions = exerciseMenuActions({ ...BASE, isInWorkspace: false })

    expect(actions).not.toContain("revealInExplorer")
    expect(actions).toContain("revealInOS")
  })

  test("Run Program needs a Python exercise on disk", function () {
    expect(exerciseMenuActions({ ...BASE, isPython: true }).slice(0, 3)).toEqual([
      "open",
      "runProgram",
      "runTests",
    ])
    expect(exerciseMenuActions({ ...BASE, isPython: true, isOnDisk: false })).not.toContain(
      "runProgram",
    )
  })

  test("Model Solution needs the exercise on disk and a solution to show", function () {
    expect(exerciseMenuActions({ ...BASE, hasModelSolution: true })).toContain("modelSolution")
    expect(exerciseMenuActions({ ...BASE, hasModelSolution: true, isOnDisk: false })).not.toContain(
      "modelSolution",
    )
  })

  test("the exercise context holds the id and a true value per action, as JSON", function () {
    const id = idOfMoocExercise("ex-1")

    expect(JSON.parse(exerciseMenuContext(id, ["open", "runTests"]))).toEqual({
      webviewSection: "tmcExercise",
      preventDefaultContextMenuItems: true,
      tmcExercise: id,
      tmcCanOpen: true,
      tmcCanRunTests: true,
    })
  })

  test("the part context holds the course, the part and a true value per action", function () {
    const courseId = idOfMoocCourse("course-1")

    expect(JSON.parse(partMenuContext(courseId, "chapter:1", ["collapseAll"]))).toEqual({
      webviewSection: "tmcPart",
      preventDefaultContextMenuItems: true,
      tmcCourse: courseId,
      tmcPart: "chapter:1",
      tmcCanCollapseAll: true,
    })
  })

  test("names the context key of an action by its camel-cased name", function () {
    expect(menuContextKey("revealInOS")).toBe("tmcCanRevealInOS")
  })
})
