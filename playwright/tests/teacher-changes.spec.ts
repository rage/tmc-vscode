import { expect } from "@playwright/test"

import { MOCK_BACKEND_URL } from "../../backend/mockSession"
import { passingExercise, pythonCourse } from "../../backend/mooc/fixtures"
import { exerciseFolder } from "../exerciseFolder"
import { vsCodeTest } from "../fixtures"
import { MoocLoginPage } from "../pages/mooc-login"
import { SidebarPage } from "../pages/sidebar"

vsCodeTest.use({ isCoursesMoocFiEnabled: true })

// What a teacher changes on the course shows in the sidebar once its Refresh is pressed.
// backend/mooc republishes an exercise and changes the AI policy on request.

const COURSE_TITLE = "MOOC Python Course"

async function postToMock(path: string, body: object): Promise<void> {
  const response = await fetch(`${MOCK_BACKEND_URL}/mooc-mock/${path}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  })
  expect(response.status).toBe(204)
}

vsCodeTest(
  "the sidebar's Refresh finds a changed exercise and a changed AI policy",
  async ({ page, webview, projectsDir }) => {
    const sidebar = new SidebarPage(page, webview)
    const toasts = await new MoocLoginPage(page, webview).recordToasts()

    await vsCodeTest.step("download the course's exercise", async () => {
      await sidebar.goto()
      await sidebar.addNewMoocCourse(COURSE_TITLE)
      await sidebar.expandPart("Exercises")
      await sidebar.runCourseMenuAction("Download All Exercises")
      // An update published before the download ends would be downloaded with it.
      await expect
        .poll(() => exerciseFolder(projectsDir, "passing_exercise"), { timeout: 30_000 })
        .toBeDefined()
      await sidebar.expectRowStatus("passing_exercise", "not started")
    })

    await vsCodeTest.step("a changed exercise shows after Refresh", async () => {
      await postToMock("publish-exercise-update", {
        exercise_id: passingExercise.slide.exercise_id,
      })

      // Updates install automatically by default, so the notice says it was updated.
      await expect(async () => {
        await sidebar.refresh()
        await expect(sidebar.notice(/updated|1 update/i)).toBeVisible({ timeout: 5_000 })
      }).toPass({ timeout: 30_000 })
    })

    await vsCodeTest.step("a changed AI policy shows after Refresh", async () => {
      await postToMock("set-ai-policy", { course_id: pythonCourse.id, ai_policy: "no_ai" })

      await sidebar.refresh()

      await expect(sidebar.notice("The AI policy of this course changed")).toBeVisible({
        timeout: 30_000,
      })
      expect((await toasts()).filter((text) => /AI policy/.test(text))).toStrictEqual([])
    })

    await vsCodeTest.step("a policy set back to none takes the notice away", async () => {
      await postToMock("set-ai-policy", { course_id: pythonCourse.id, ai_policy: "not_set" })

      await sidebar.refresh()

      await expect(sidebar.notice("The AI policy of this course changed")).toBeHidden({
        timeout: 30_000,
      })
      expect((await toasts()).filter((text) => /AI policy/.test(text))).toStrictEqual([])
    })
  },
)
