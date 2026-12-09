import { expect } from "@playwright/test"
import type { Locator } from "@playwright/test"

import { exerciseFolder } from "../exerciseFolder"
import { vsCodeTest } from "../fixtures"
import { ExplorerPage } from "../pages/explorer"
import { SidebarPage } from "../pages/sidebar"
import { TmcPage } from "../pages/tmc"

vsCodeTest.use({ isCoursesMoocFiEnabled: true })

// The way from a course just added to the code of its exercises, and from a passed exercise
// to the next one, without the Explorer: backend/mooc/fixtures.ts serves the courses.

vsCodeTest(
  "a course just added opens in the sidebar, which downloads it and opens its workspace",
  async ({ page, webview, projectsDir }) => {
    const sidebar = new SidebarPage(page, webview)
    const courseTitle = "MOOC Python Course"

    await vsCodeTest.step(
      "adding the course shows it in the sidebar, not a notification",
      async () => {
        await sidebar.goto()
        await sidebar.addNewMoocCourse(courseTitle)
        await sidebar.expandPart("Exercises")
        await sidebar.expectRowStatus("passing_exercise", "not started")
        await expect(sidebar.block()).toContainText("Continue with")
        await expect(sidebar.notificationToast(`Added ${courseTitle}.`)).toBeHidden()
      },
    )

    await vsCodeTest.step("Download All Exercises downloads without a notification", async () => {
      await sidebar.runCourseMenuAction("Download All Exercises")
      // The row reads the same before the download starts as after it ends.
      await expect
        .poll(() => exerciseFolder(projectsDir, "passing_exercise"), { timeout: 30_000 })
        .toBeDefined()
      await expect(sidebar.row("passing_exercise")).not.toHaveAccessibleName(/downloading/)
      await expect(sidebar.notificationToast("Downloading exercises…")).toBeHidden()
    })

    await vsCodeTest.step("open the course workspace from the sidebar", async () => {
      await sidebar.openCourseWorkspace()
      // The window reloads into the course workspace, on the sidebar rather than the Explorer.
      await expect(page).toHaveTitle(/\(mooc\) \(Workspace\)/, { timeout: 30_000 })
      await sidebar.expectCourse(courseTitle)
      await expect(page.locator(".explorer-folders-view")).toBeHidden()
    })

    await vsCodeTest.step(
      "in its workspace, the exercise to continue with is open and current",
      async () => {
        await expect(page.getByRole("tab", { name: /passing_exercise\.py/ })).toBeVisible()
        await sidebar.expectCurrentExercise("passing_exercise")
      },
    )

    await vsCodeTest.step("the workspace's roots are its open exercises", async () => {
      await page
        .locator('[id="workbench\\.parts\\.activitybar"]')
        .getByRole("tab", { name: /^Explorer/ })
        .click()
      await expect(
        page.locator(".explorer-folders-view").getByText("passing_exercise", { exact: true }),
      ).toBeVisible()
    })
  },
)

vsCodeTest(
  "selecting an exercise opens its code, and a pass leads on to the next one",
  async ({ page, webview }) => {
    const sidebar = new SidebarPage(page, webview)
    const explorer = new ExplorerPage(page)
    const sidePanel = new TmcPage(page, webview).getSidePanel()
    const courseTitle = "MOOC Variants Course"
    const code = page.locator(".monaco-editor").getByText("def hello()")

    await vsCodeTest.step(
      "selecting an exercise not downloaded downloads it and shows its code in its workspace",
      async () => {
        await sidebar.goto()
        await sidebar.addNewMoocCourse(courseTitle)
        await sidebar.expandPart("Exercises")
        await sidebar.expectRowStatus("mixed_task_exercise", "not started")
        await sidebar.openExercise("mixed_task_exercise")
        await expect(page).toHaveTitle(/\(mooc\) \(Workspace\)/, { timeout: 30_000 })
        await expect(code).toBeVisible()
      },
    )

    await vsCodeTest.step(
      "in the course workspace, selecting it shows its code again",
      async () => {
        await sidebar.goto()
        await sidebar.expandPart("Exercises")
        await sidebar.openExercise("mixed_task_exercise")
        await expect(code).toBeVisible()
      },
    )

    await vsCodeTest.step("submit it and go on to the next exercise left to do", async () => {
      await code.click()
      await page
        .getByRole("toolbar", { name: "Editor actions" })
        .getByLabel("Submit", { exact: true })
        .click()
      await expect(sidePanel.getByRole("heading", { name: "Passed", exact: true })).toBeVisible()
      // The deadline of the exercise between them has passed, so it is skipped.
      await sidePanel.getByRole("button", { name: "Next: future_deadline_exercise" }).click()

      await sidebar.goto()
      await sidebar.expectCurrentExercise("future_deadline_exercise")
      await expect(page.getByRole("tab", { name: /passing_exercise\.py/ }).last()).toBeVisible()
    })

    await vsCodeTest.step(
      "exercise files open in the first group, beside the results screen, never twice",
      async () => {
        const groups = page.locator(".editor-group-container")
        const codeTabs = (group: number): Locator =>
          groups.nth(group).getByRole("tab", { name: /\.py\b/ })
        const results = sidePanel.getByRole("heading", { level: 1 })
        const shownFirst = (exercise: string): Locator =>
          groups.nth(0).getByRole("tab", { selected: true }).filter({ hasText: exercise })
        await page
          .getByRole("toolbar", { name: "Editor actions" })
          .getByLabel("Run Tests", { exact: true })
          .click()
        await expect(results).toBeVisible()
        await expect(groups).toHaveCount(2)
        await expect(codeTabs(0)).toHaveCount(2)
        await expect(codeTabs(1)).toHaveCount(0)

        // From the results screen's group, the sidebar lands on the tab already open in the
        // first group, and the Explorer opens a new file there too.
        await results.click()
        await sidebar.openExercise("mixed_task_exercise")
        await expect(shownFirst("mixed_task_exercise")).toBeVisible()
        await groups
          .nth(1)
          .getByRole("tab", { name: /^Results/ })
          .click()
        // The exercise roots sort by name, so the first test folder is future_deadline_exercise's.
        await explorer.show()
        const files = page.getByRole("tree", { name: "Files Explorer" })
        const tests = files.getByRole("treeitem", { name: "test", exact: true }).first()
        if ((await tests.getAttribute("aria-expanded")) !== "true") {
          await tests.click()
        }
        await files.getByRole("treeitem", { name: "test_passing_exercise.py" }).first().click()
        await expect(shownFirst("test_passing_exercise.py")).toBeVisible()
        await expect(codeTabs(1)).toHaveCount(0)
        await expect(codeTabs(0)).toHaveCount(3)
        await expect(groups).toHaveCount(2)
      },
    )
  },
)
