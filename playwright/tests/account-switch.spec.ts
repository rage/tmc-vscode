import { expect } from "@playwright/test"
import type { Page } from "@playwright/test"

import { MOCK_BACKEND_URL } from "../../backend/mockSession"
import { MOCK_DEFAULT_USER_ID } from "../../backend/mooc/fixtures"
import { vsCodeTest } from "../fixtures"
import { AddCoursePage } from "../pages/add-course"
import { MoocLoginPage } from "../pages/mooc-login"
import { SidebarPage } from "../pages/sidebar"

vsCodeTest.use({ isCoursesMoocFiEnabled: true })

const OTHER_STUDENT_ID = "0d6a3a7e-1f0b-4c8e-8f3d-6b2a9c4e5f70"

function accountStatusBarItem(page: Page, name: RegExp) {
  return page.locator('[id="workbench.parts.statusbar"]').getByRole("button", { name })
}

async function setCurrentUser(id: string): Promise<void> {
  const switched = await fetch(`${MOCK_BACKEND_URL}/mooc-mock/set-current-user`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ id }),
  })
  expect(switched.status).toBe(204)
}

vsCodeTest.describe(() => {
  vsCodeTest.use({ seedTmcCredentials: false })

  vsCodeTest(
    "another student logging in can move the exercises aside until their owner is back",
    async ({ page, webview }) => {
      const sidebar = new SidebarPage(page, webview)
      const moocLoginPage = new MoocLoginPage(page, webview)
      const courseTitle = "MOOC Python Course"
      const exerciseName = "passing_exercise"
      const sourceTab = page.getByRole("tab", { name: /passing_exercise\.py/ })

      await vsCodeTest.step("the first student logs in and downloads an exercise", async () => {
        await moocLoginPage.gotoFromSidebar()
        await expect(moocLoginPage.statusBarMessage("Logged in.")).toBeVisible()
        await new AddCoursePage(page, webview).addMoocCourse(courseTitle)
        await sidebar.goto()
        await sidebar.expectCourse(courseTitle)
        await sidebar.expandPart(courseTitle)
        await sidebar.openExercise(exerciseName)
        await expect(sourceTab).toBeVisible()
      })

      await vsCodeTest.step("they log out and another student logs in", async () => {
        await sidebar.runPaletteCommand("TestMyCode: Log Out")
        await expect(sidebar.statusBarMessage("Logged out.")).toBeVisible()
        await setCurrentUser(OTHER_STUDENT_ID)
        await accountStatusBarItem(page, /not logged in/).click()
        await expect(moocLoginPage.statusBarMessage("Logged in.")).toBeVisible()
      })

      await vsCodeTest.step("moving the first student's exercises aside", async () => {
        const dialog = moocLoginPage
          .modalDialog()
          .filter({ hasText: "were downloaded by another MOOC.fi account" })
        await expect(dialog).toBeVisible()
        await dialog.getByRole("button", { name: "Move Them Aside" }).click()
        await expect(
          sidebar.notificationToast("Moved the other account's exercises to"),
        ).toBeVisible()
        // Their course is set aside with the exercises.
        await expect(sidebar.courseDropdown()).toBeHidden()
        await expect(
          sidebar.frame().getByRole("button", { name: "Add a Course", exact: true }),
        ).toBeVisible()
        await expect(sourceTab).toBeHidden()
      })

      await vsCodeTest.step("the first student logging in again gets them back", async () => {
        await sidebar.runPaletteCommand("TestMyCode: Log Out")
        await expect(sidebar.statusBarMessage("Logged out.")).toBeVisible()
        await setCurrentUser(MOCK_DEFAULT_USER_ID)
        await accountStatusBarItem(page, /not logged in/).click()
        await expect(
          sidebar.notificationToast("Brought back your exercises that another login moved"),
        ).toBeVisible()
        await expect(moocLoginPage.modalDialog()).toBeHidden()
        await sidebar.expectCourse(courseTitle)
        await sidebar.expandPart(courseTitle)
        await expect(sidebar.row(exerciseName)).toBeVisible()
      })
    },
  )
})
