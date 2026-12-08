import { expect } from "@playwright/test"

import { MOCK_BACKEND_URL } from "../../backend/mockSession"
import { passingExercise } from "../../backend/mooc/fixtures"
import { vsCodeTest } from "../fixtures"
import { ExplorerPage } from "../pages/explorer"
import { SidebarPage } from "../pages/sidebar"
import { TmcPage } from "../pages/tmc"

vsCodeTest.use({ isCoursesMoocFiEnabled: true })

// What a screen says in place of a notification. A failure of something it started shows in it,
// and a notification tells of the failure only while the sidebar is out of sight. A local pass
// while logged out shows in the results screen. backend/mooc serves the course and fails a
// download on request.

const COURSE_TITLE = "MOOC Python Course"

async function failNextArchiveDownload(delayMs = 0): Promise<void> {
  const armed = await fetch(`${MOCK_BACKEND_URL}/mooc-mock/fail-next-archive`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ delayMs }),
  })
  expect(armed.status).toBe(204)
}

vsCodeTest(
  "the sidebar shows a failed download in place, and notifies it only while hidden",
  async ({ page, webview }) => {
    const sidebar = new SidebarPage(page, webview)
    const toast = page
      .locator(".notifications-toasts .notification-toast")
      .filter({ hasText: /Could not download/ })

    await vsCodeTest.step("a failure on screen shows in the sidebar alone", async () => {
      await sidebar.goto()
      await sidebar.addNewMoocCourse(COURSE_TITLE)
      await sidebar.expandPart("Exercises")
      await failNextArchiveDownload()

      await sidebar.runCourseMenuAction("Download All Exercises")

      await sidebar.expectRowStatus("passing_exercise", "download failed")
      await expect(toast).toHaveCount(0)
    })

    await vsCodeTest.step("a failure while hidden is notified, and shown once back", async () => {
      await failNextArchiveDownload(8_000)
      await sidebar.runCourseMenuAction("Download All Exercises")
      await new ExplorerPage(page).show()

      await expect(toast).toBeVisible({ timeout: 30_000 })
      await sidebar.goto()
      await sidebar.expectRowStatus("passing_exercise", "download failed")
    })
  },
)

vsCodeTest(
  "a pass while logged out offers Log In to Submit, and with nothing left the sidebar says so",
  async ({ page, webview }) => {
    const sidebar = new SidebarPage(page, webview)
    const tmc = new TmcPage(page, webview)
    const code = page.locator(".monaco-editor").getByText("def hello()")
    const passToast = page
      .locator(".notifications-toasts .notification-toast")
      .filter({ hasText: "All tests of passing_exercise passed" })

    await vsCodeTest.step("open the exercise in its course workspace, then log out", async () => {
      await sidebar.goto()
      await sidebar.addNewMoocCourse(COURSE_TITLE)
      await sidebar.expandPart("Exercises")
      await sidebar.openExercise("passing_exercise")
      await new ExplorerPage(page).openPath(["src", "passing_exercise.py"])
      await expect(code).toBeVisible({ timeout: 30_000 })
      await sidebar.runPaletteCommand("TestMyCode: Log Out")
      await expect(sidebar.statusBarMessage("Logged out.")).toBeVisible()
    })

    await vsCodeTest.step("passing tests offer to log in from the results screen", async () => {
      await code.click()
      await page
        .getByRole("toolbar", { name: "Editor actions" })
        .getByLabel("Run Tests", { exact: true })
        .click()
      const results = await tmc.panelHeaded("passing_exercise")
      await expect(
        results.getByRole("heading", { name: "Tests pass on your computer" }),
      ).toBeVisible()
      await expect(passToast).toHaveCount(0)

      await results.getByRole("button", { name: "Log In to Submit" }).click()

      await expect(results.getByRole("heading", { name: "Passed", exact: true })).toBeVisible({
        timeout: 30_000,
      })
    })

    await vsCodeTest.step(
      "Open Next Exercise with nothing left shows the sidebar's notice",
      async () => {
        await code.click()
        await tmc.runExercisePaletteCommand("TestMyCode: Open Next Exercise")

        await expect(sidebar.notice("Nothing left to do")).toBeVisible({ timeout: 30_000 })
      },
    )
  },
)

vsCodeTest(
  "after a Log Out, an exercise not downloaded asks to log in, and is not marked failed",
  async ({ page, webview }) => {
    const sidebar = new SidebarPage(page, webview)
    const loginToast = page
      .locator(".notifications-toasts .notification-toast")
      .filter({ hasText: "Log in with your MOOC.fi account" })

    await vsCodeTest.step("add the course, then log out", async () => {
      await sidebar.goto()
      await sidebar.addNewMoocCourse(COURSE_TITLE)
      await sidebar.runPaletteCommand("TestMyCode: Log Out")
      await expect(sidebar.statusBarMessage("Logged out.")).toBeVisible()
    })

    await vsCodeTest.step("the sidebar offers no download, only its notice's Log In", async () => {
      await sidebar.expectCourse(COURSE_TITLE)
      await expect(
        sidebar.notices().getByRole("button", { name: "Log In", exact: true }),
      ).toBeVisible()
      await sidebar.expandPart("Exercises")
      await sidebar.expectRowStatus("passing_exercise", "not started")
      await expect(sidebar.frame().getByRole("alert")).toHaveCount(0)
    })

    await vsCodeTest.step("opening it from the sidebar asks to log in", async () => {
      // Logged out, a click on the row asks to log in instead of downloading.
      await sidebar.row("passing_exercise").click()

      await expect(loginToast).toBeVisible({ timeout: 30_000 })
      await expect(sidebar.row("passing_exercise")).not.toHaveAccessibleName(/download failed/i)
      await sidebar.expectRowStatus("passing_exercise", "not started")
      await expect(sidebar.frame().getByRole("alert")).toHaveCount(0)
    })
  },
)

vsCodeTest(
  "a failed update shows in the sidebar's updates notice, with Try Again",
  async ({ page, webview }) => {
    const sidebar = new SidebarPage(page, webview)
    const failedNotice = /Couldn't update passing_exercise/

    await vsCodeTest.step("download the course's exercise by opening it", async () => {
      await sidebar.goto()
      await sidebar.addNewMoocCourse(COURSE_TITLE)
      await sidebar.expandPart("Exercises")
      await sidebar.openExercise("passing_exercise")
    })

    await vsCodeTest.step("an update that fails shows as a warning in its notice", async () => {
      const published = await fetch(`${MOCK_BACKEND_URL}/mooc-mock/publish-exercise-update`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ exercise_id: passingExercise.slide.exercise_id }),
      })
      expect(published.status).toBe(204)
      await failNextArchiveDownload()

      // Updates install automatically once the check finds them, so this one fails at once.
      await sidebar.runPaletteCommand("TestMyCode: Update Exercises")

      await expect(sidebar.notice(failedNotice)).toBeVisible({ timeout: 30_000 })
      await expect(sidebar.frame().getByRole("alert")).toHaveCount(0)
    })

    await vsCodeTest.step("Try Again updates the exercise and clears the warning", async () => {
      await sidebar.runNoticeAction(failedNotice, "Try Again")

      await expect(sidebar.notice(failedNotice)).toBeHidden({ timeout: 30_000 })
      await expect(sidebar.notice(/update/i)).toHaveCount(0)
    })
  },
)
