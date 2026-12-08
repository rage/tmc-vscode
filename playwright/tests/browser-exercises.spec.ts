import * as fs from "fs"
import { join } from "node:path"

import { expect } from "@playwright/test"

import { vsCodeTest } from "../fixtures"
import { ExplorerPage } from "../pages/explorer"
import { SidebarPage } from "../pages/sidebar"
import { TmcPage } from "../pages/tmc"

// "browser_exercise" (backend/mooc/fixtures.ts) is answered on the course page only, and comes
// first in its course.

const COURSE_TITLE = "MOOC Variants Course"

vsCodeTest.use({ isCoursesMoocFiEnabled: true })

vsCodeTest(
  "a browser exercise is counted, not listed, and never the one to continue with",
  async ({ page, userDataDir, webview }) => {
    const sidebar = new SidebarPage(page, webview)
    const sidePanel = new TmcPage(page, webview).getSidePanel()
    const browserRow = sidebar.row("browser_exercise")

    await vsCodeTest.step("the sidebar counts it as done on the course page", async () => {
      await sidebar.goto()
      await sidebar.addNewMoocCourse(COURSE_TITLE)
      await sidebar.expandPart(COURSE_TITLE)
      await expect(sidebar.row("mixed_task_exercise")).toBeVisible()
      await sidebar.expectRowStatus("1 exercise", "on the course page")
      await expect(browserRow).toHaveCount(0)
      await expect(sidebar.block()).not.toContainText("browser_exercise")
    })

    await vsCodeTest.step("pass the first exercise there is to do in VS Code", async () => {
      await sidebar.openExercise("mixed_task_exercise")
      await new ExplorerPage(page).openPath(["src", "passing_exercise.py"])
      await page.getByText("def hello()").click()
      await page
        .getByRole("toolbar", { name: "Editor actions" })
        .getByLabel("Submit", { exact: true })
        .click()
      await expect(sidePanel.getByRole("heading", { name: "Passed", exact: true })).toBeVisible()
    })

    await vsCodeTest.step("Next Exercise goes on past the browser exercise", async () => {
      await sidebar.goto()
      await sidebar.blockButton("Next Exercise").click()
      await sidebar.expectCurrentExercise("future_deadline_exercise")
    })

    await vsCodeTest.step("the setting lists it, to open and work on in VS Code", async () => {
      const settingsFile = join(userDataDir, "User", "settings.json")
      const settings = JSON.parse(fs.readFileSync(settingsFile, "utf-8")) as Record<string, unknown>
      fs.writeFileSync(
        settingsFile,
        JSON.stringify({ ...settings, "testMyCode.showBrowserExercises": true }),
      )
      await sidebar.goto()
      await expect(sidebar.row("1 exercise")).toHaveCount(0)
      await sidebar.expectRowStatus("browser_exercise", "not started")
      await sidebar.openExercise("browser_exercise")
    })
  },
)
