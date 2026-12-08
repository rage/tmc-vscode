import { expect } from "@playwright/test"

import { MOCK_BACKEND_URL } from "../../backend/mockSession"
import { pythonCourse } from "../../backend/mooc/fixtures"
import { vsCodeTest } from "../fixtures"
import { SidebarPage } from "../pages/sidebar"
import { TmcPage } from "../pages/tmc"

vsCodeTest.use({ isCoursesMoocFiEnabled: true })

// What the sidebar says about a courses.mooc.fi course beyond its exercises: where its
// material is, and that the student is no longer enrolled on it or can no longer reach it at
// all. backend/mooc serves the course.

const COURSE_TITLE = "MOOC Python Course"

vsCodeTest(
  "the sidebar links a mooc course and its exercise to their material",
  async ({ page, webview }) => {
    const sidebar = new SidebarPage(page, webview)

    await sidebar.goto()
    await sidebar.addNewMoocCourse(COURSE_TITLE)

    const courseMenu = await sidebar.openCourseMenu()
    await expect(courseMenu.getByRole("menuitem", { name: "Find Course Online" })).toBeVisible()
    await page.keyboard.press("Escape")

    await sidebar.expandPart(COURSE_TITLE)
    await sidebar.openExercise("passing_exercise")
    const moreMenu = await sidebar.openMoreMenu()
    await expect(moreMenu.getByRole("menuitem", { name: "Exercise Page" })).toBeVisible()
  },
)

vsCodeTest(
  "the sidebar says when the student is no longer enrolled on a mooc course",
  async ({ page, webview }) => {
    const sidebar = new SidebarPage(page, webview)
    const sidePanel = new TmcPage(page, webview).getSidePanel()
    const notice = sidebar.notice(/enrolled/)
    const code = page.locator(".monaco-editor").getByText("def hello()")

    await vsCodeTest.step("open the exercise in its course workspace", async () => {
      await sidebar.goto()
      await sidebar.addNewMoocCourse(COURSE_TITLE)
      await sidebar.expandPart(COURSE_TITLE)
      await sidebar.openExercise("passing_exercise")
      await expect(page).toHaveTitle(/\(mooc\) \(Workspace\)/, { timeout: 30_000 })
      await expect(code).toBeVisible()
    })

    await vsCodeTest.step("a submission refused as not enrolled marks the course", async () => {
      expect((await setEnrolled(false)).status).toBe(204)
      await code.click()
      await page
        .getByRole("toolbar", { name: "Editor actions" })
        .getByLabel("Submit", { exact: true })
        .click()
      // Once the course is marked, the refusal heads the result instead of the failed submit.
      await expect(sidePanel.getByRole("heading", { name: "Not enrolled" })).toBeVisible()

      await sidebar.goto()
      await expect(notice).toBeVisible()
      await expect(notice.getByRole("button", { name: "Enroll Again", exact: true })).toBeVisible()
    })

    await vsCodeTest.step("enrolling again and refreshing clears it", async () => {
      expect((await setEnrolled(true)).status).toBe(204)
      await sidebar.refresh()

      await expect(notice).toBeHidden()
    })
  },
)

vsCodeTest(
  "the sidebar says when a mooc course can no longer be reached, and removes it",
  async ({ page, webview }) => {
    const sidebar = new SidebarPage(page, webview)
    const noAccess = sidebar.notice("You no longer have access to this course")
    const gone = sidebar.notice("This course no longer exists")

    await vsCodeTest.step("download the course's exercises", async () => {
      await sidebar.goto()
      await sidebar.addNewMoocCourse(COURSE_TITLE)
      await sidebar.runCourseMenuAction("Download All Exercises")
      await sidebar.expandPart(COURSE_TITLE)
      await expect(sidebar.row("passing_exercise")).toBeVisible()
    })

    await vsCodeTest.step(
      "a course closed to students says so and offers nothing to download",
      async () => {
        expect((await setCourseAccess("forbidden")).status).toBe(204)
        await sidebar.refresh()

        await expect(noAccess).toBeVisible()
        const courseMenu = await sidebar.openCourseMenu()
        await expect(
          courseMenu.getByRole("menuitem", { name: "Download All Exercises" }),
        ).toHaveCount(0)
        await page.keyboard.press("Escape")
      },
    )

    await vsCodeTest.step("access back, a refresh clears it", async () => {
      expect((await setCourseAccess("open")).status).toBe(204)
      await sidebar.refresh()

      await expect(noAccess).toBeHidden()
    })

    await vsCodeTest.step("a deleted course can be removed from its notice", async () => {
      expect((await setCourseAccess("deleted")).status).toBe(204)
      await sidebar.refresh()
      await expect(gone).toBeVisible()

      await sidebar.runNoticeAction("This course no longer exists", "Remove Course")
      await page
        .locator(".monaco-dialog-box")
        .getByRole("button", { name: "Remove Course", exact: true })
        .click()

      await expect(sidebar.courseDropdown()).toHaveCount(0)
    })
  },
)

function setCourseAccess(access: "open" | "forbidden" | "deleted"): Promise<Response> {
  return fetch(`${MOCK_BACKEND_URL}/mooc-mock/set-course-access`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ course_id: pythonCourse.id, access }),
  })
}

function setEnrolled(enrolled: boolean): Promise<Response> {
  return fetch(`${MOCK_BACKEND_URL}/mooc-mock/set-enrolled`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ course_id: pythonCourse.id, enrolled }),
  })
}
