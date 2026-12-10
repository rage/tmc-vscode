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
  const context = {
    "test-my-code:Initialized": true,
    "test-my-code:WorkspaceActive": true,
    "test-my-code:LoggedIn": true,
    resourcePath: "/tmc/course/ex1",
  }

  test("offers every action of the sidebar's exercise menu that works from a file", function () {
    expect(shownMenu("tmc.exercise", context)).toEqual([
      "tmc.testExercise",
      "tmc.submitExercise",
      "tmc.showExerciseResults",
      "tmc.pasteExercise",
      "tmc.downloadOldSubmission",
      "tmc.resetExercise",
      "tmc.openNextExercise",
      "tmc.showModelSolution",
      "tmc.openExerciseMaterial",
    ])
  })

  test("offers Run Program on a Python exercise's folder and its Python files only", function () {
    const python = { ...context, "test-my-code:PythonExerciseFolders": ["/tmc/course/ex1"] }

    expect(shownMenu("tmc.exercise", python)[0]).toBe("tmc.runProgram")
    expect(
      shownMenu("tmc.exercise", {
        ...context,
        resourcePath: "/tmc/course/ex1/src/a.py",
        resourceExtname: ".py",
      })[0],
    ).toBe("tmc.runProgram")
    expect(shownMenu("tmc.exercise", { ...context, resourceExtname: ".java" })).not.toContain(
      "tmc.runProgram",
    )
  })

  test("offers only what works without a login while logged out", function () {
    expect(shownMenu("tmc.exercise", { ...context, "test-my-code:LoggedIn": false })).toEqual([
      "tmc.testExercise",
      "tmc.openNextExercise",
      "tmc.showModelSolution",
      "tmc.openExerciseMaterial",
    ])
  })

  test("hides Submit and Get Help on an exercise the backend refuses", function () {
    const shown = shownMenu("tmc.exercise", {
      ...context,
      "test-my-code:SubmitRefusedExerciseFolders": ["/tmc/course/ex1"],
    })

    expect(shown).not.toContain("tmc.submitExercise")
    expect(shown).not.toContain("tmc.pasteExercise")
    expect(shown).toContain("tmc.showExerciseResults")
  })

  test("hides everything that needs the backend on a removed exercise", function () {
    const shown = shownMenu("tmc.exercise", {
      ...context,
      "test-my-code:RemovedExerciseFolders": ["/tmc/course/ex1"],
    })

    expect(shown).toEqual([
      "tmc.testExercise",
      "tmc.openNextExercise",
      "tmc.showModelSolution",
      "tmc.openExerciseMaterial",
    ])
  })

  test("hides Model Solution and Open Course Material where there is none", function () {
    const folders = ["/tmc/course/ex1"]
    const shown = shownMenu("tmc.exercise", {
      ...context,
      "test-my-code:NoModelSolutionExerciseFolders": folders,
      "test-my-code:NoExercisePageExerciseFolders": folders,
    })

    expect(shown).not.toContain("tmc.showModelSolution")
    expect(shown).not.toContain("tmc.openExerciseMaterial")
  })

  test("shows the submenu on exercise folders and what is inside them, not on other folders", function () {
    const folders = { "test-my-code:ExerciseFolders": ["/tmc/course/ex1"] }
    const submenuShown = (extra: Record<string, string | boolean>): boolean =>
      shownMenu("explorer/context", { ...context, resourceScheme: "file", ...folders, ...extra })
        .length > 0

    expect(submenuShown({ explorerResourceIsRoot: true })).toBe(true)
    expect(
      submenuShown({ explorerResourceIsRoot: false, resourcePath: "/tmc/course/ex1/a.py" }),
    ).toBe(true)
    expect(submenuShown({ explorerResourceIsRoot: true, resourcePath: "/home/me/notes" })).toBe(
      false,
    )
    expect(submenuShown({ resourceScheme: "vscode-remote" })).toBe(false)
  })
})

suite("the sidebar's context menus", function () {
  const context = { webviewId: "tmc.sidebar", "test-my-code:Initialized": true }

  test("show an exercise's menu in the order of its actions, and only what applies", function () {
    const shown = shownMenu("webview/context", {
      ...context,
      webviewSection: "tmcExercise",
      tmcCanSubmit: true,
      tmcCanOpen: true,
      tmcCanReset: true,
      tmcCanRunTests: true,
      tmcCanRunProgram: true,
      tmcCanRevealInOS: true,
    })

    expect(shown).toEqual([
      "tmc.sidebar.exercise.open",
      "tmc.sidebar.exercise.runProgram",
      "tmc.sidebar.exercise.runTests",
      "tmc.sidebar.exercise.submit",
      "tmc.sidebar.exercise.revealInOS",
      "tmc.sidebar.exercise.reset",
    ])
  })

  test("show a part's menu on a part heading only", function () {
    const part = { ...context, tmcCanCollapseAll: true, tmcCanExpandAll: true, tmcCanOpen: true }

    expect(shownMenu("webview/context", { ...part, webviewSection: "tmcPart" })).toEqual([
      "tmc.sidebar.part.collapseAll",
      "tmc.sidebar.part.expandAll",
    ])
  })

  test("show nothing in another webview or before activation", function () {
    const exercise = { webviewSection: "tmcExercise", tmcCanOpen: true }

    expect(shownMenu("webview/context", { ...context, ...exercise, webviewId: "other" })).toEqual(
      [],
    )
    expect(shownMenu("webview/context", { ...exercise, webviewId: "tmc.sidebar" })).toEqual([])
  })

  test("keep every command out of the palette", function () {
    const palette = new Map(manifestMenu("commandPalette").map((e) => [e.command, e.when]))

    for (const { command } of manifestMenu("webview/context")) {
      expect(palette.get(command), command).toBe("false")
    }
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
