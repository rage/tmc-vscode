import { expect } from "@playwright/test"

import { vsCodeTest } from "../fixtures"
import { SidebarPage } from "../pages/sidebar"
import { TmcPage } from "../pages/tmc"

vsCodeTest.use({ isCoursesMoocFiEnabled: true })

// A window reload renders the sidebar afresh from what the extension host holds.
vsCodeTest(
  "the sidebar shows the course again after a window reload",
  async ({ page, webview }) => {
    const sidebar = new SidebarPage(page, webview)

    await sidebar.goto()
    await sidebar.addNewCourse("Python Course")

    await sidebar.reloadingWindow(() => sidebar.runPaletteCommand("Developer: Reload Window"))
    await sidebar.goto()

    await sidebar.expectCourse("Python Course")
  },
)

vsCodeTest(
  "a submission result in a background tab is gone after a window reload",
  async ({ page, webview }) => {
    const sidebar = new SidebarPage(page, webview)
    const sidePanel = new TmcPage(page, webview).getSidePanel()
    const courseTitle = "MOOC Variants Course"
    const code = page.locator(".monaco-editor").getByText("def hello()")
    const submissionTab = page.getByRole("tab", { name: /^Results: / })

    await vsCodeTest.step("submit an exercise in its course workspace", async () => {
      await sidebar.goto()
      await sidebar.addNewMoocCourse(courseTitle)
      await sidebar.expandPart(courseTitle)
      await sidebar.openExercise("mixed_task_exercise")
      await expect(code).toBeVisible()
      await code.click()
      await page
        .getByRole("toolbar", { name: "Editor actions" })
        .getByLabel("Submit", { exact: true })
        .click()
      await expect(sidePanel.getByRole("heading", { name: "Passed", exact: true })).toBeVisible()
    })

    await vsCodeTest.step("hide the result behind another editor in its group", async () => {
      await submissionTab.click()
      await sidebar.runPaletteCommand("File: New Untitled Text File")
      // Unsaved text makes VS Code restore the editor, in front of the result.
      await page.keyboard.type("notes")
      await expect(submissionTab).toHaveAttribute("aria-selected", "false")
    })

    await vsCodeTest.step("reload the window", async () => {
      await sidebar.runPaletteCommand("Developer: Reload Window")
      await expect(page.getByRole("tab", { name: /^Untitled-1/ })).toBeVisible({ timeout: 30_000 })
      await expect(submissionTab).toHaveCount(0, { timeout: 30_000 })
    })
  },
)
