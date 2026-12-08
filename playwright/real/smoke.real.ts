import * as fs from "fs"
import { join } from "node:path"

import { expect } from "@playwright/test"

import { AddCoursePage } from "../pages/add-course"
import { ExplorerPage } from "../pages/explorer"
import { SidebarPage } from "../pages/sidebar"
import { TestResultsPage } from "../pages/test-results"

import { completeDeviceLogin, realTest, resetRun, shot, workspaceFile } from "./harness"
import { dumpTree, exerciseDir, revealRow, toasts } from "./helpers"

const COURSE = process.env.COURSE_NAME ?? "Introduction to everything"
const EXERCISE = "python3_simple"
const FILE = "arithfuncs.py"

realTest.beforeAll(() => {
  if (!process.env.KEEP_RUN) resetRun()
})

realTest("smoke: log in, add the course, download an exercise, run its tests", async ({ page, webview, openedExternalUrls }) => {
  const sidebar = new SidebarPage(page, webview)
  const explorer = new ExplorerPage(page)
  const testResults = new TestResultsPage(page, webview)

  await realTest.step("log in with the device flow", async () => {
    await sidebar.goto()
    await sidebar.firstRunLogIn().click()
    await completeDeviceLogin(page, openedExternalUrls)
    await shot(page, "logged-in")
  })

  await realTest.step("add the course from the add-course screen the login opens", async () => {
    const addCourse = new AddCoursePage(page, webview)
    await addCourse.expectShown()
    await addCourse.addMoocCourse(COURSE)
    await sidebar.expectCourse(COURSE)
  })

  await realTest.step("download and open the exercise", async () => {
    await revealRow(page, sidebar, EXERCISE)
    await dumpTree(sidebar)
    await sidebar.openExercise(EXERCISE)
    expect(fs.existsSync(join(exerciseDir(), "src", FILE))).toBe(true)
    await shot(page, "exercise-downloaded")
  })

  await realTest.step("run the tests on the stub: they fail", async () => {
    await expect.poll(() => workspaceFile(), { timeout: 60_000 }).toBeTruthy()
    await page.waitForTimeout(3000)
    await explorer.openPath(["src", FILE])
    await expect(page.getByText("return 0").first()).toBeVisible()
    await page.getByText("return 0").first().click()
    await page.getByRole("toolbar", { name: "Editor actions" }).getByLabel("Run Tests", { exact: true }).click()
    await testResults.open()
    await expect(page.getByText(/AssertionError|0 != 3/).first()).toBeVisible({ timeout: 120_000 })
    console.log("TOASTS", await toasts(page))
    console.log("SCREENSHOT", await shot(page, "tests-run"))
  })
})
