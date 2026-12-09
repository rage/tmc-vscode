import { expect } from "@playwright/test"

import { vsCodeTest } from "../fixtures"
import { SidebarPage } from "../pages/sidebar"

// Open Next Exercise goes forward in the course only. From its last exercise it opens none and
// says so in the sidebar, which still offers the earlier ones left to do.

vsCodeTest(
  "Open Next Exercise from the last exercise says so in the sidebar, not opening an earlier exercise",
  async ({ page, webview }) => {
    const sidebar = new SidebarPage(page, webview)
    const code = page.locator(".monaco-editor").getByText("def hello()")

    await vsCodeTest.step("open the course's last exercise, leaving the first undone", async () => {
      await sidebar.goto()
      await sidebar.addNewCourse("Python Course")
      await sidebar.expandPart("Part 1")
      await sidebar.openExercise("02_failing_exercise")
      await expect(code).toBeVisible({ timeout: 30_000 })
    })

    await vsCodeTest.step("Open Next Exercise shows a last-exercise notice", async () => {
      await code.click()
      await sidebar.runExercisePaletteCommand("TestMyCode: Open Next Exercise")

      await sidebar.goto()
      await expect(sidebar.notice(/last exercise/i)).toBeVisible({ timeout: 30_000 })
      await sidebar.expectCurrentExercise("02_failing_exercise")
      await sidebar.expectRowStatus("01_passing_exercise", "not started")
    })
  },
)
