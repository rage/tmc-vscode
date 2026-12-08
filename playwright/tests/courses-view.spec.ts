import { expect } from "@playwright/test"

import { vsCodeTest } from "../fixtures"
import { CoursesViewPage } from "../pages/courses-view"

// The Courses view's bulk actions: a part's own Download, and Close and Open on a
// multi-row selection. The session comes from the tmc credentials the fixture seeds.
vsCodeTest(
  "downloads a part, then closes and opens exercises together",
  async ({ page, webview }) => {
    const coursesView = new CoursesViewPage(page, webview)
    const passing = coursesView.row("01_passing_exercise")
    const failing = coursesView.row("02_failing_exercise")

    await vsCodeTest.step("add the course and show its part", async () => {
      await coursesView.goto()
      await coursesView.addNewCourse("Python Course")
      await coursesView.expand(coursesView.row("Python Course"))
      await expect(coursesView.row("Part 1")).toHaveAccessibleName(/, 0 of 2 passed/)
    })

    await vsCodeTest.step("download every exercise of the part at once", async () => {
      await coursesView.runInlineAction(coursesView.row("Part 1"), "Download")
      await expect(passing).toHaveAccessibleName(/, (downloaded|in workspace),/)
      await expect(failing).toHaveAccessibleName(/, (downloaded|in workspace),/)
    })

    await vsCodeTest.step(
      "open the course workspace, where selecting opens exercises",
      async () => {
        await coursesView.openCourseWorkspace("Python Course")
        await coursesView.goto()
        await coursesView.expand(coursesView.row("Python Course"))
        await coursesView.expand(coursesView.row("Part 1"))
      },
    )

    await vsCodeTest.step("close both from one selection", async () => {
      await passing.click()
      await failing.click({ modifiers: ["ControlOrMeta"] })
      await coursesView.runContextMenuCommand(failing, "Close Exercise")
      await expect(passing).toHaveAccessibleName(/, closed,/)
      await expect(failing).toHaveAccessibleName(/, closed,/)
    })

    await vsCodeTest.step("selecting a closed exercise opens it alone, and its code", async () => {
      await passing.click()
      await expect(passing).toHaveAccessibleName(/, (downloaded|in workspace),/)
      await expect(failing).toHaveAccessibleName(/, closed,/)
      await expect(page.getByRole("tab", { name: /passing_exercise\.py/ })).toBeVisible()
    })
  },
)
