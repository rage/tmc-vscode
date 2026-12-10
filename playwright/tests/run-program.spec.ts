import { expect } from "@playwright/test"

import { vsCodeTest } from "../fixtures"
import { SidebarPage } from "../pages/sidebar"

// Without the Python extension, Run Program runs the program in a terminal of its own.

vsCodeTest(
  "a Python exercise runs its program from the sidebar, the editor title and a CodeLens",
  async ({ page, webview }) => {
    const sidebar = new SidebarPage(page, webview)
    const exercise = "01_passing_exercise"
    const editorActions = page.getByRole("toolbar", { name: "Editor actions" })

    await vsCodeTest.step("open a Python exercise", async () => {
      await sidebar.goto()
      await sidebar.addNewCourse("Python Course")
      await sidebar.expandPart("Part 1")
      await sidebar.openExercise(exercise)
      await expect(page.locator(".monaco-editor").getByText("def hello()")).toBeVisible()
    })

    await vsCodeTest.step("the editor offers Run Program and Run Tests, not Submit", async () => {
      await expect(editorActions.getByLabel("Run Program", { exact: true })).toBeVisible()
      await expect(editorActions.getByLabel("Run Tests", { exact: true })).toBeVisible()
      await expect(editorActions.getByLabel("Submit", { exact: true })).toHaveCount(0)
      await expect(page.locator(".codelens-decoration").getByText("Run")).toBeVisible()
    })

    await vsCodeTest.step(
      "the sidebar leads with Run Program, which opens a terminal",
      async () => {
        await sidebar.goto()
        await expect(sidebar.blockButton("Run Program")).toBeVisible()
        await sidebar.blockButton("Run Program").click()
        await expect(
          page.getByRole("textbox", { name: new RegExp(`^Terminal \\d+, Run \\S*${exercise}`) }),
        ).toBeVisible({ timeout: 30_000 })
      },
    )
  },
)
