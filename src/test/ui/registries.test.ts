import { afterEach, expect, suite, test, vi } from "vitest"

import { downloadFailures } from "../../ui/downloadFailures"
import { failedUpdates } from "../../ui/failedUpdates"
import { updateablesRegistry } from "../../ui/updateablesRegistry"
import {
  idOfMoocCourse,
  idOfMoocExercise,
  idOfTmcCourse,
  idOfTmcExercise,
} from "../fixtures/identifiers"

const tmcCourse = idOfTmcCourse(1)
const otherTmcCourse = idOfTmcCourse(2)
const moocCourse = idOfMoocCourse("11111111-2222-3333-4444-555555555555")

afterEach(() => {
  updateablesRegistry.clear()
  downloadFailures.clear()
  failedUpdates.clear()
})

suite("updateables registry", () => {
  test("an unknown course has no updateables", () => {
    expect(updateablesRegistry.get(tmcCourse)).toEqual([])
  })

  test("keeps courses apart, including across backends", () => {
    const first = [idOfTmcExercise(101)]
    const second = [idOfTmcExercise(202)]
    const mooc = [idOfMoocExercise("aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee")]

    updateablesRegistry.setMany([[tmcCourse, first]])
    updateablesRegistry.setMany([[otherTmcCourse, second]])
    updateablesRegistry.setMany([[moocCourse, mooc]])

    expect(updateablesRegistry.get(tmcCourse)).toEqual(first)
    expect(updateablesRegistry.get(otherTmcCourse)).toEqual(second)
    expect(updateablesRegistry.get(moocCourse)).toEqual(mooc)
  })

  test("keeps a tmc and a mooc course with the same id apart", () => {
    const tmc = [idOfTmcExercise(101)]
    updateablesRegistry.setMany([[idOfTmcCourse(1), tmc]])
    updateablesRegistry.setMany([[idOfMoocCourse("1"), []]])

    expect(updateablesRegistry.get(idOfTmcCourse(1))).toEqual(tmc)
  })

  test("a later list replaces the course's list rather than adding to it", () => {
    updateablesRegistry.setMany([[tmcCourse, [idOfTmcExercise(101)]]])
    updateablesRegistry.setMany([[tmcCourse, []]])

    expect(updateablesRegistry.get(tmcCourse)).toEqual([])
  })

  test("looks up by value, not by object identity", () => {
    updateablesRegistry.setMany([[idOfTmcCourse(1), [idOfTmcExercise(101)]]])

    expect(updateablesRegistry.get(idOfTmcCourse(1))).toHaveLength(1)
  })

  test("announces every change", () => {
    const changed = vi.fn()
    const subscription = updateablesRegistry.onDidChange(changed)

    updateablesRegistry.setMany([[tmcCourse, []]])
    updateablesRegistry.clear()
    subscription.dispose()

    expect(changed).toHaveBeenCalledTimes(2)
  })

  test("sets several courses as one change", () => {
    const changed = vi.fn()
    const subscription = updateablesRegistry.onDidChange(changed)

    updateablesRegistry.setMany([
      [tmcCourse, [idOfTmcExercise(101)]],
      [moocCourse, []],
    ])
    subscription.dispose()

    expect(changed).toHaveBeenCalledOnce()
    expect(updateablesRegistry.get(tmcCourse)).toEqual([idOfTmcExercise(101)])
  })
})

suite("removed exercises", () => {
  test("a backend's later report replaces its earlier one and leaves the other backend's", () => {
    updateablesRegistry.setRemoved("tmc", [idOfTmcExercise(1)])
    updateablesRegistry.setRemoved("mooc", [idOfMoocExercise("1")])
    updateablesRegistry.setRemoved("tmc", [idOfTmcExercise(2)])

    expect(updateablesRegistry.isRemoved(idOfTmcExercise(1))).toBe(false)
    expect(updateablesRegistry.isRemoved(idOfTmcExercise(2))).toBe(true)
    expect(updateablesRegistry.isRemoved(idOfMoocExercise("1"))).toBe(true)
  })

  test("are forgotten on clear, which announces it", () => {
    updateablesRegistry.setRemoved("tmc", [idOfTmcExercise(1)])
    const changed = vi.fn()
    const subscription = updateablesRegistry.onDidChange(changed)

    updateablesRegistry.clear()
    subscription.dispose()

    expect(changed).toHaveBeenCalledOnce()
    expect(updateablesRegistry.isRemoved(idOfTmcExercise(1))).toBe(false)
  })
})

suite("download failures", () => {
  const first = idOfTmcExercise(101)
  const second = idOfTmcExercise(102)

  test("remembers a failure until the exercise is downloaded", () => {
    downloadFailures.record([first, second], [])
    downloadFailures.record([], [first])

    expect(downloadFailures.has(first)).toBe(false)
    expect(downloadFailures.has(second)).toBe(true)
  })

  test("keeps a tmc and a mooc exercise with the same id apart", () => {
    downloadFailures.record([idOfTmcExercise(1)], [])

    expect(downloadFailures.has(idOfMoocExercise("1"))).toBe(false)
  })

  test("announces every change", () => {
    const changed = vi.fn()
    const subscription = downloadFailures.onDidChange(changed)

    downloadFailures.record([first], [])
    downloadFailures.clear()
    subscription.dispose()

    expect(changed).toHaveBeenCalledTimes(2)
  })
})

const failure = (exerciseId: number): Parameters<typeof failedUpdates.record>[0][number] => ({
  courseId: tmcCourse,
  exerciseId: idOfTmcExercise(exerciseId),
  exerciseName: `exercise_${exerciseId}`,
  reason: "Some exercises could not be downloaded. Try again.",
})

suite("failed updates", () => {
  test("forgets an exercise once it updates", () => {
    updateablesRegistry.setMany([[tmcCourse, [idOfTmcExercise(1), idOfTmcExercise(2)]]])
    failedUpdates.record([failure(1), failure(2)], [])

    failedUpdates.record([], [idOfTmcExercise(1)])

    expect(failedUpdates.all()).toEqual([failure(2)])
  })

  test("forgets an exercise that no longer has an update", () => {
    updateablesRegistry.setMany([[tmcCourse, [idOfTmcExercise(1), idOfTmcExercise(2)]]])
    failedUpdates.record([failure(1), failure(2)], [])
    const changed = vi.fn()
    const subscription = failedUpdates.onDidChange(changed)

    updateablesRegistry.setMany([[tmcCourse, [idOfTmcExercise(2)]]])
    subscription.dispose()

    expect(failedUpdates.all()).toEqual([failure(2)])
    expect(changed).toHaveBeenCalledOnce()
  })
})
