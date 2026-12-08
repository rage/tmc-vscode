import { expect } from "@playwright/test"

import { vsCodeTest } from "../fixtures"
import { SidebarPage } from "../pages/sidebar"

vsCodeTest.use({ isCoursesMoocFiEnabled: true })

// The test VS Code has no extensions installed, so the mock's Python course lacks its extension.
const COURSE_TITLE = "MOOC Python Course"
const INSTALL_SENTENCE = "Install the Python extension to run and debug your code."

vsCodeTest(
  "a Python course without the Python extension asks to install it, in the sidebar and once on open",
  async ({ page, webview }) => {
    const sidebar = new SidebarPage(page, webview)
    const toast = page
      .locator(".notifications-toasts .notification-toast")
      .filter({ hasText: INSTALL_SENTENCE })

    await vsCodeTest.step("the sidebar asks once an exercise is downloaded", async () => {
      await sidebar.goto()
      await sidebar.addNewMoocCourse(COURSE_TITLE)
      await expect(sidebar.notices()).toHaveCount(0)
      await sidebar.runCourseMenuAction("Download All Exercises")

      const notice = sidebar.notice(INSTALL_SENTENCE)
      await expect(notice).toBeVisible({ timeout: 30_000 })
      await expect(notice.getByRole("button", { name: "Install", exact: true })).toBeVisible()
    })

    await vsCodeTest.step("opening the exercise asks once, with Install", async () => {
      await sidebar.expandPart(COURSE_TITLE)
      await sidebar.openExercise("passing_exercise")
      await expect(page.getByRole("tab", { name: /passing_exercise\.py/ })).toBeVisible({
        timeout: 30_000,
      })

      await expect(toast).toHaveCount(1)
      await expect(toast.getByRole("button", { name: "Install" })).toBeVisible()
    })

    await vsCodeTest.step("opening it again does not ask again", async () => {
      await sidebar.runPaletteCommand("Notifications: Clear All Notifications")
      await expect(toast).toHaveCount(0)
      // The tab's own button: a palette command can lose its input to the editor the click focuses.
      await page
        .getByRole("tab", { name: /passing_exercise\.py/ })
        .getByRole("button", { name: /^Close/ })
        .click()
      await expect(page.getByRole("tab", { name: /passing_exercise\.py/ })).toHaveCount(0)
      await sidebar.goto()
      await sidebar.expandPart(COURSE_TITLE)
      await sidebar.openExercise("passing_exercise")
      await expect(page.getByRole("tab", { name: /passing_exercise\.py/ })).toBeVisible({
        timeout: 30_000,
      })

      await expect(toast).toHaveCount(0)
    })
  },
)
