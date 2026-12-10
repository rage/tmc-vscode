import { expect } from "@playwright/test"

import { MOCK_BACKEND_URL } from "../../backend/mockSession"
import { passingExercise } from "../../backend/mooc/fixtures"
import { vsCodeTest } from "../fixtures"
import { SidebarPage } from "../pages/sidebar"
import { TmcPage } from "../pages/tmc"

vsCodeTest.use({ isCoursesMoocFiEnabled: true })

// What courses.mooc.fi tells about an exercise after it leaves the student's hands: the
// server's test results of a submission, and that a downloaded exercise was deleted from its
// course. backend/mooc/fixtures.ts serves the courses.

vsCodeTest("a failing submission lists the server's tests", async ({ page, webview }) => {
  const sidebar = new SidebarPage(page, webview)
  const sidePanel = new TmcPage(page, webview).getSidePanel()
  const courseTitle = "MOOC Extra Course"

  await vsCodeTest.step("open the exercise", async () => {
    await sidebar.goto()
    await sidebar.addNewMoocCourse(courseTitle)
    await sidebar.expandPart("Exercises")
    await sidebar.openExercise("failing_exercise")
  })

  await vsCodeTest.step("submit it and see which test failed, and why", async () => {
    await page.locator(".monaco-editor").first().click()
    await page
      .getByRole("toolbar", { name: "Editor actions" })
      .getByLabel("Submit", { exact: true })
      .click()
    await expect(sidePanel.getByRole("heading", { name: "Not passed", exact: true })).toBeVisible()
    await expect(sidePanel.getByText("1 of 2 tests passed")).toBeVisible()
    await expect(sidePanel.getByText("HelloTest.counts", { exact: true })).toBeVisible()
    await expect(sidePanel.getByText("expected 2 but was 1")).toBeVisible()
  })

  await vsCodeTest.step("the submission's page is a button, not a menu item", async () => {
    await expect(
      sidePanel.getByRole("button", { name: "Show Submission in Browser", exact: true }),
    ).toBeVisible()
  })
})

vsCodeTest(
  "an exercise deleted from its course stays on disk, marked removed in the sidebar",
  async ({ page, webview }) => {
    const sidebar = new SidebarPage(page, webview)
    const courseTitle = "MOOC Python Course"

    await vsCodeTest.step("open the exercise, which downloads it", async () => {
      await sidebar.goto()
      await sidebar.addNewMoocCourse(courseTitle)
      await sidebar.expandPart("Exercises")
      await sidebar.openExercise("passing_exercise")
      await sidebar.goto()
    })

    await vsCodeTest.step("a check for updates finds it removed, without failing", async () => {
      const removed = await fetch(`${MOCK_BACKEND_URL}/mooc-mock/set-exercise-removed`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ exercise_id: passingExercise.slide.exercise_id, removed: true }),
      })
      expect(removed.status).toBe(204)
      await sidebar.runPaletteCommand("TestMyCode: Update Exercises")

      await sidebar.expectRowStatus("passing_exercise", "removed from the course")
      await expect(sidebar.notificationToast("Could not check")).toBeHidden()
    })
  },
)

vsCodeTest(
  "the last try asks first, and an exercise out of tries offers no Submit",
  async ({ page, webview }) => {
    const sidebar = new SidebarPage(page, webview)
    const sidePanel = new TmcPage(page, webview).getSidePanel()
    const courseTitle = "MOOC Variants Course"
    const submitButton = page
      .getByRole("toolbar", { name: "Editor actions" })
      .getByLabel("Submit", { exact: true })

    await vsCodeTest.step("open the exercise, which has one try, in its workspace", async () => {
      await sidebar.goto()
      await sidebar.addNewMoocCourse(courseTitle)
      await sidebar.expandPart("Exercises")
      await sidebar.expectRowStatus("limited_tries_exercise", /1 try left/)
      await sidebar.openExercise("limited_tries_exercise")
      await expect(page.getByText("def hello()")).toBeVisible()
    })

    await vsCodeTest.step("submitting asks first, as it is the last try", async () => {
      await page.getByText("def hello()").click()
      await submitButton.click()
      const dialog = page.locator(".monaco-dialog-box")
      await expect(dialog).toContainText("This is your last try on limited_tries_exercise. Submit?")
      await dialog.getByRole("button", { name: "Submit", exact: true }).click()
      await expect(
        sidePanel.getByRole("heading", { name: "Not passed", exact: true }),
      ).toBeVisible()
    })

    await vsCodeTest.step("Submit is gone everywhere, and the reason is given", async () => {
      await expect(
        sidePanel.getByText("You have no tries left on limited_tries_exercise", { exact: false }),
      ).toBeVisible()
      await expect(sidePanel.getByRole("button", { name: "Submit Again" })).toHaveCount(0)
      await expect(sidePanel.getByRole("button", { name: "Show Model Solution" })).toHaveCount(0)
      await sidebar.goto()
      await sidebar.expandPart("Exercises")
      await sidebar.expectRowStatus("limited_tries_exercise", "out of tries")
      await expect(sidebar.blockButton("Submit")).toHaveCount(0)
      await page.getByText("def hello()").click()
      await expect(submitButton).toHaveCount(0)
    })
  },
)
