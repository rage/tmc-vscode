import * as fs from "fs"
import { join } from "node:path"

import { expect } from "@playwright/test"
import type { FrameLocator, Locator } from "@playwright/test"

import { VSCODE_TEST_VERSION } from "../../config"
import { courseWorkspaceSettings } from "../courseWorkspace"
import { BASE_USER_SETTINGS, vsCodeTest } from "../fixtures"
import { ExplorerPage } from "../pages/explorer"
import { SidebarPage } from "../pages/sidebar"
import { TestResultsPage } from "../pages/test-results"
import { TmcPage } from "../pages/tmc"

// Both arrived in VS Code 1.104; an older one does not declare them, so nothing writes them.
const SETTINGS_SINCE_1_104 = { "chat.disableAIFeatures": true, "chat.mcp.access": "none" }

/** Whether the VS Code under test is 1.104 or newer; a channel name such as "stable" is. */
function isAtLeast1104(version: string): boolean {
  const match = /^(\d+)\.(\d+)\./.exec(version)
  return !match || Number(match[1]) > 1 || Number(match[2]) >= 104
}

interface Exercise {
  course: string
  name: string
  file_path: string[]
  file_contents: string
  /** The test's name as the Test Results view labels it. */
  test_name: string
  expected_result: "pass" | "fail"
}

const exercises: Exercise[] = [
  {
    course: "Python Course",
    name: "01_passing_exercise",
    file_path: ["src", "passing_exercise.py"],
    file_contents: "def hello()",
    test_name: "PassingExercise: test_passing",
    expected_result: "pass",
  },
  {
    course: "Python Course",
    name: "02_failing_exercise",
    file_path: ["src", "failing_exercise.py"],
    file_contents: "def hello()",
    test_name: "FailingExercise: test_failing",
    expected_result: "fail",
  },
]

for (const exercise of exercises) {
  // The title doubles as the trace filename (fixtures.ts); a constant one would overwrite traces.
  vsCodeTest(`can complete ${exercise.name}`, async ({ page, userDataDir, webview }) => {
    const sidebar = new SidebarPage(page, webview)
    const testResultsPage = new TestResultsPage(page, webview)
    const sidePanel = new TmcPage(page, webview).getSidePanel()
    const explorerPage = new ExplorerPage(page)

    // The session comes from the tmc credentials the fixture seeds (fixtures.ts).
    await vsCodeTest.step("open the sidebar", async () => {
      await sidebar.goto()
    })

    await vsCodeTest.step("add the course, whose part lists the exercise", async () => {
      await sidebar.addNewCourse(exercise.course)
      await sidebar.expandPart("Part 1")
      await sidebar.expectRowStatus(exercise.name, "not started")
    })

    await vsCodeTest.step("open the exercise, which opens its course workspace", async () => {
      await sidebar.openExercise(exercise.name)
    })

    await vsCodeTest.step("the course workspace turns AI assistance off", async () => {
      const hasNewerSettings = isAtLeast1104(VSCODE_TEST_VERSION)
      await expect
        .poll(() => courseWorkspaceSettings(userDataDir))
        .toMatchObject({
          "chat.agent.enabled": false,
          "chat.extensionTools.enabled": false,
          "editor.inlineSuggest.enabled": false,
          ...(hasNewerSettings ? SETTINGS_SINCE_1_104 : {}),
        })
      if (!hasNewerSettings) {
        const settings = courseWorkspaceSettings(userDataDir)
        for (const section of Object.keys(SETTINGS_SINCE_1_104)) {
          expect(settings).not.toHaveProperty([section])
        }
      }
      const userSettings = JSON.parse(
        fs.readFileSync(join(userDataDir, "User", "settings.json"), "utf-8"),
      )
      expect(userSettings).toStrictEqual(BASE_USER_SETTINGS)
    })

    await vsCodeTest.step("open exercise file", async () => {
      await explorerPage.openPath(exercise.file_path)
      await expect(page.getByText(exercise.file_contents)).toBeVisible()
    })

    await vsCodeTest.step("the sidebar's block names the open exercise", async () => {
      await sidebar.goto()
      await sidebar.expectCurrentExercise(exercise.name)
      await expect(sidebar.row(exercise.name)).toHaveAttribute("aria-current", "true")
    })

    await vsCodeTest.step("run tests from the sidebar", async () => {
      await sidebar.blockButton("Run Tests").click()
      if (exercise.expected_result === "pass") {
        await expect(passedLocally(sidePanel)).toBeVisible()
      }
      if (exercise.expected_result === "fail") {
        await expect(
          sidePanel.getByRole("heading", { name: "1 of 1 test failed", exact: true }),
        ).toBeVisible()
        await expect(sidePanel.getByRole("button", { name: "Need help?" })).toBeVisible()
        await expect(passedLocally(sidePanel)).toBeHidden()
        // The run shows in the results panel; the bottom view opens only on request.
        await expect(page.getByRole("tab", { name: "Test Results" })).toBeHidden()
      }
      await expect(sidebar.block()).toContainText(
        exercise.expected_result === "pass" ? "All tests pass" : "0 of 1 tests pass",
      )
      await testResultsPage.open()
      await expect(testResultsPage.result(exercise.test_name).first()).toBeVisible()
      if (exercise.expected_result === "fail") {
        await expect(testResultsPage.result("1 of 1 tests failed.").first()).toBeVisible()
      }
    })

    await vsCodeTest.step("running the tests again clears the old results at once", async () => {
      const running = sidePanel.getByRole("heading", { name: "Running tests…", exact: true })
      const rerunFromResults = sidePanel.getByRole("button", { name: "Run Tests", exact: true })
      if (exercise.expected_result === "fail") {
        await rerunFromResults.click()
        await expect(running).toBeVisible()
        await expect(sidePanel.getByText("1 of 1 test failed")).toBeHidden()
        await expect(
          sidePanel.getByRole("heading", { name: "1 of 1 test failed", exact: true }),
        ).toBeVisible()
        await expect(running).toBeHidden()
      } else {
        // A pass leaves Submit as the results screen's only button, so another run starts elsewhere.
        await sidebar.blockButton("Run Tests").click()
        await expect(running).toBeVisible()
        await expect(passedLocally(sidePanel)).toBeHidden()
        await expect(passedLocally(sidePanel)).toBeVisible()
        await expect(running).toBeHidden()
      }
    })

    await vsCodeTest.step("the results screen offers Submit after the run", async () => {
      const submit = sidePanel.getByRole("button", { name: "Submit", exact: true })
      await expect(submit).toBeVisible()
      await expect(sidePanel.getByRole("button", { name: "Not Now" })).toBeHidden()
      expect(
        await submit.evaluate((button) =>
          Boolean((button as HTMLElement & { secondary: boolean }).secondary),
        ),
      ).toBe(exercise.expected_result === "fail")
    })

    await vsCodeTest.step("submit from the results screen", async () => {
      const expectedString = expectedResultInSubmissionView(exercise.expected_result)
      await expect(
        sidePanel.getByRole("heading", { name: expectedString, exact: true }),
      ).toBeHidden()
      await sidePanel.getByRole("button", { name: "Submit", exact: true }).click()
      await expect(
        sidePanel.getByRole("heading", { name: expectedString, exact: true }),
      ).toBeVisible()
    })

    await vsCodeTest.step("the score, History and the sidebar agree", async () => {
      const isPassed = exercise.expected_result === "pass"
      await expect(sidePanel.getByRole("meter", { name: "Points" })).toHaveAttribute(
        "aria-valuenow",
        isPassed ? "1" : "0",
      )
      await sidebar.goto()
      await sidebar.expectRowStatus(exercise.name, isPassed ? /passed\b/ : /in progress\b/)
      if (isPassed) {
        await expect(sidebar.blockButton("Next Exercise")).toBeVisible()
      }
      await sidePanel.getByRole("button", { name: "History" }).click()
      await expect(
        sidePanel.getByRole("listitem").filter({ hasText: "Latest" }).first(),
      ).toContainText(isPassed ? "1 / 1" : "0 / 1")
    })
  })
}

/** The results screen's heading after an all-passing local run, which offers Submit. */
function passedLocally(sidePanel: FrameLocator): Locator {
  return sidePanel.getByRole("heading", { name: "Tests pass on your computer" })
}

function expectedResultInSubmissionView(expectedResult: "pass" | "fail"): string {
  if (expectedResult === "pass") {
    return "Passed"
  }
  return "Not passed"
}

/** The folder of the exercise whose slug ends in `name` under `root`, wherever the CLI put it. */
function exerciseFolder(root: string, name: string): string | undefined {
  for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
    if (!entry.isDirectory()) {
      continue
    }
    const entryPath = join(root, entry.name)
    if (entry.name.endsWith(name)) {
      return entryPath
    }
    const found = exerciseFolder(entryPath, name)
    if (found) {
      return found
    }
  }
  return undefined
}

vsCodeTest(
  "submitting an exercise whose source file is gone asks first",
  async ({ page, webview, projectsDir }) => {
    const sidebar = new SidebarPage(page, webview)
    const course = "Python Course"
    const exercise = "01_passing_exercise"

    await vsCodeTest.step("download it into the course workspace", async () => {
      await sidebar.goto()
      await sidebar.addNewCourse(course)
      await sidebar.expandPart("Part 1")
      await sidebar.openExercise(exercise)
    })

    await vsCodeTest.step("delete its source file and submit", async () => {
      const folder = exerciseFolder(projectsDir, exercise)
      expect(folder).toBeDefined()
      fs.rmSync(join(folder ?? "", "src", "passing_exercise.py"))
      await sidebar.goto()
      await sidebar.expectCurrentExercise(exercise)
      await sidebar.blockButton("Submit").click()
      const question = page
        .locator(".monaco-dialog-box")
        .filter({ hasText: new RegExp(`is missing from \\S*${exercise}\\. Submit anyway\\?`) })
      await expect(question).toBeVisible()
      await question.getByRole("button", { name: "Cancel" }).click()
      await expect(question).toBeHidden()
      await expect(
        new TmcPage(page, webview).getSidePanel().getByRole("heading", { name: /tests/ }),
      ).toBeHidden()
    })
  },
)
