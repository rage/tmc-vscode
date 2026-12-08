import { expect } from "@playwright/test"

import { MOCK_BACKEND_URL } from "../../backend/mockSession"
import { pendingManualExercise } from "../../backend/mooc/fixtures"
import { vsCodeTest } from "../fixtures"
import { ExplorerPage } from "../pages/explorer"
import { SidebarPage } from "../pages/sidebar"

vsCodeTest.use({ isCoursesMoocFiEnabled: true })

const COURSE_TITLE = "MOOC Extra Course"
const NEW_EXERCISE_NOTICE = /1 new exercise/

async function postToMock(path: string, body: object): Promise<void> {
  const response = await fetch(`${MOCK_BACKEND_URL}/mooc-mock/${path}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  })
  expect(response.status).toBe(204)
}

/** Adds the course without one of its exercises, which the teacher publishes afterwards. */
async function addCourseThenPublishExercise(sidebar: SidebarPage): Promise<void> {
  const exercise = { exercise_id: pendingManualExercise.slide.exercise_id }
  await postToMock("set-exercise-removed", { ...exercise, removed: true })
  await sidebar.goto()
  await sidebar.addNewMoocCourse(COURSE_TITLE)
  await postToMock("set-exercise-removed", { ...exercise, removed: false })
}

vsCodeTest.describe(() => {
  vsCodeTest.use({ userSettings: { "testMyCode.newExercises": "ask" } })

  vsCodeTest(
    "a course's new exercises are offered by a sidebar notice, and Download downloads them",
    async ({ page, webview }) => {
      const sidebar = new SidebarPage(page, webview)

      await addCourseThenPublishExercise(sidebar)
      await sidebar.refresh()

      await expect(sidebar.notice(NEW_EXERCISE_NOTICE)).toBeVisible({ timeout: 30_000 })
      await expect(
        sidebar.notice(NEW_EXERCISE_NOTICE).getByRole("button", { name: "Show", exact: true }),
      ).toBeVisible()
      await sidebar.runNoticeAction(NEW_EXERCISE_NOTICE, "Download")

      await expect(sidebar.notice(NEW_EXERCISE_NOTICE)).toBeHidden({ timeout: 30_000 })
      await sidebar.expandPart("Exercises")
      await expect(sidebar.row(pendingManualExercise.slide.exercise_name)).toBeVisible()
    },
  )
})

vsCodeTest.describe(() => {
  vsCodeTest.use({ userSettings: { "testMyCode.newExercises": "download" } })

  vsCodeTest(
    "new exercises download by themselves when set to, and the notice counts them",
    async ({ page, webview }) => {
      const sidebar = new SidebarPage(page, webview)

      await addCourseThenPublishExercise(sidebar)
      await sidebar.refresh()

      await expect(sidebar.notice(NEW_EXERCISE_NOTICE)).toBeVisible({ timeout: 30_000 })
      await expect(
        sidebar.notice(NEW_EXERCISE_NOTICE).getByRole("button", { name: "Download", exact: true }),
      ).toBeHidden()
      await sidebar.runNoticeAction(NEW_EXERCISE_NOTICE, "Show")
      await expect(sidebar.row(pendingManualExercise.slide.exercise_name)).toBeVisible()
    },
  )
})

vsCodeTest(
  "a job running out of sight shows in the status bar, which brings back the sidebar",
  async ({ page, webview }) => {
    const sidebar = new SidebarPage(page, webview)
    const spinner = page
      .locator('[id="workbench.parts.statusbar"]')
      .getByRole("button", { name: /^TestMyCode: Downloading/ })

    await sidebar.goto()
    await sidebar.addNewMoocCourse(COURSE_TITLE)
    await postToMock("delay-next-archive", { delayMs: 10_000 })
    await sidebar.runCourseMenuAction("Download All Exercises")
    await new ExplorerPage(page).show()

    await expect(spinner).toBeVisible()
    await spinner.click()

    await sidebar.expectCourse(COURSE_TITLE)
    await expect(spinner).toBeHidden({ timeout: 30_000 })
  },
)

vsCodeTest(
  "a long job's progress is notified only while the sidebar is out of sight",
  async ({ page, webview }) => {
    const sidebar = new SidebarPage(page, webview)
    const progress = page
      .locator(".notifications-toasts .notification-toast")
      .filter({ hasText: "Downloading 2 exercises" })

    await sidebar.goto()
    await sidebar.addNewMoocCourse(COURSE_TITLE)
    await postToMock("delay-next-archive", { delayMs: 10_000 })
    await sidebar.runCourseMenuAction("Download All Exercises")
    await expect(
      page
        .locator('[id="workbench.parts.statusbar"]')
        .getByRole("button", { name: /^TestMyCode: Downloading 2 exercises/ }),
    ).toBeVisible()
    await expect(progress).toHaveCount(0)

    await new ExplorerPage(page).show()

    await expect(progress).toBeVisible()
    await expect(progress).toBeHidden({ timeout: 30_000 })
  },
)
