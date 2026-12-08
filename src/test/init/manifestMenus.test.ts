import { evaluateWhen, manifestMenu, shownMenu } from "../support/manifestMenus"

suite("the manifest's when clauses", function () {
  test("the evaluator reads the manifest's syntax", function () {
    expect(evaluateWhen("a && (b || !c)", { a: true, b: false, c: false })).toBe(true)
    expect(evaluateWhen("a && (b || !c)", { a: true, b: false, c: true })).toBe(false)
    expect(evaluateWhen("view == tmc.sidebar", { view: "tmc.sidebar" })).toBe(true)
    expect(evaluateWhen("x =~ /^exercise\\.(a|b)(\\.|$)/", { x: "exercise.b.passed" })).toBe(true)
  })
})

suite("the Explorer's TestMyCode menu", function () {
  test("offers only Run Tests, Submit, Get Help and History, and Submit only while logged in", function () {
    const context = { "test-my-code:Initialized": true, "test-my-code:WorkspaceActive": true }

    expect(shownMenu("tmc.exercise", { ...context, "test-my-code:LoggedIn": true })).toEqual([
      "tmc.testExercise",
      "tmc.submitExercise",
      "tmc.pasteExercise",
      "tmc.downloadOldSubmission",
    ])
    expect(shownMenu("tmc.exercise", { ...context, "test-my-code:LoggedIn": false })).toEqual([
      "tmc.testExercise",
    ])
  })
})

suite("the command palette in a light window", function () {
  test("offers the entry commands, which start the full activation, and nothing else", function () {
    const palette = manifestMenu("commandPalette")
    const shown = palette
      .filter(
        (entry) =>
          entry.when === undefined || evaluateWhen(entry.when, { "test-my-code:Light": true }),
      )
      .map((entry) => entry.command)

    expect(shown.toSorted()).toEqual(["tmc.addNewCourse", "tmc.myCourses", "tmc.showMoocLogin"])
  })
})
