import * as fs from "fs"
import { join } from "node:path"

import { expect } from "@playwright/test"

import { vsCodeTest } from "../fixtures"
import { CourseHomePage } from "../pages/course-home"
import { CoursesViewPage } from "../pages/courses-view"
import { ExplorerPage } from "../pages/explorer"
import { TmcPage } from "../pages/tmc"

// "browser_exercise" (backend/mooc/fixtures.ts) is answered on the course page only, and comes
// first in its course.

const COURSE_TITLE = "MOOC Variants Course"

vsCodeTest.use({ isCoursesMoocFiEnabled: true })

vsCodeTest(
  "a browser exercise is counted, not listed, and never the one to continue with",
  async ({ page, userDataDir, webview }) => {
    const coursesView = new CoursesViewPage(page, webview)
    const courseHome = new CourseHomePage(page, webview)
    const tmc = new TmcPage(page, webview)
    const sidePanel = tmc.getSidePanel()
    const browserRow = coursesView.row("browser_exercise")

    await vsCodeTest.step("the Courses view and course home count it with a link", async () => {
      await coursesView.goto()
      await coursesView.addNewMoocCourse(COURSE_TITLE)
      await expect(webview.getByText("1 more exercise is done on the course page.")).toBeVisible()
      await expect(webview.getByRole("button", { name: "Open course page" })).toBeVisible()
      await expect(courseHome.row("browser_exercise")).toHaveCount(0)

      await coursesView.expand(coursesView.row(COURSE_TITLE))
      await expect(coursesView.row("mixed_task_exercise")).toBeVisible()
      await expect(coursesView.row("1 exercise")).toHaveAccessibleName(
        "1 exercise, on the course page",
      )
      await expect(browserRow).toHaveCount(0)
    })

    await vsCodeTest.step("pass the first exercise there is to do in VS Code", async () => {
      const mixed = coursesView.row("mixed_task_exercise")
      await coursesView.runInlineAction(mixed, "Download")
      await expect(mixed).toHaveAccessibleName(/, (downloaded|in workspace),/)
      await coursesView.openCourseWorkspace(COURSE_TITLE)
      await new ExplorerPage(page).openPath(["src", "passing_exercise.py"])
      await page.getByText("def hello()").click()
      await page
        .getByRole("toolbar", { name: "Editor actions" })
        .getByLabel("Submit", { exact: true })
        .click()
      await expect(sidePanel.getByRole("heading", { name: "Passed", exact: true })).toBeVisible()
    })

    await vsCodeTest.step("the course home goes on past the browser exercise", async () => {
      await page.getByRole("tab", { name: new RegExp(`^${COURSE_TITLE}`) }).click()
      const home = await tmc.panelHeaded(COURSE_TITLE)
      await expect(
        home.getByRole("button", { name: "Download and Open: future_deadline_exercise" }),
      ).toBeVisible()
    })

    await vsCodeTest.step("the setting lists it, to download and work on in VS Code", async () => {
      const settingsFile = join(userDataDir, "User", "settings.json")
      const settings = JSON.parse(fs.readFileSync(settingsFile, "utf-8")) as Record<string, unknown>
      fs.writeFileSync(
        settingsFile,
        JSON.stringify({ ...settings, "testMyCode.showBrowserExercises": true }),
      )
      await coursesView.goto()
      await expect(coursesView.row("1 exercise")).toHaveCount(0)
      await expect(browserRow).toHaveAccessibleName(/, not downloaded(,|$)/)
      await coursesView.runInlineAction(browserRow, "Download")
      await expect(browserRow).toHaveAccessibleName(/, (downloaded|in workspace),/)
    })
  },
)
