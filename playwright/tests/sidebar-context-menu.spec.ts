import { expect } from "@playwright/test"
import type { Locator, Page } from "@playwright/test"

import { vsCodeTest } from "../fixtures"
import { SidebarPage } from "../pages/sidebar"
import { TmcPage } from "../pages/tmc"

vsCodeTest.use({ userSettings: { "testMyCode.revealOpenedExerciseInExplorer": true } })

// Right-clicking a row or heading of the sidebar raises VS Code's own context menu, which the
// extension fills (package.json, `webview/context`). Opening an exercise shows its file in the
// Explorer unless the sidebar is showing or `testMyCode.revealOpenedExerciseInExplorer` is off.

function menuItem(page: Page, name: string): Locator {
  return page.locator(".monaco-menu").getByRole("menuitem", { name, exact: true })
}

function failingExerciseTab(page: Page): Locator {
  return page.getByRole("tab", { name: /^failing_exercise\.py/ })
}

/** A synthetic click on a monaco menu item does not activate it; Enter on the hovered one does. */
async function chooseMenuItem(page: Page, name: string): Promise<void> {
  const item = menuItem(page, name)
  await item.hover()
  await page.keyboard.press("Enter")
  await expect(item).toBeHidden()
}

vsCodeTest(
  "opening an exercise keeps the sidebar showing; a row's context menu offers its actions",
  async ({ page, webview }) => {
    const sidebar = new SidebarPage(page, webview)
    const sidePanel = new TmcPage(page, webview).getSidePanel()

    await vsCodeTest.step("opening the course workspace leaves the sidebar showing", async () => {
      await sidebar.goto()
      await sidebar.addNewCourse("Python Course")
      await sidebar.expandPart("Part 1")
      await sidebar.openCourseWorkspace()
      await sidebar.expectCourse("Python Course")
      await expect(page.locator(".explorer-folders-view")).toBeHidden()
    })

    await vsCodeTest.step("opening an exercise from the sidebar keeps it showing", async () => {
      await sidebar.expandPart("Part 1")
      await sidebar.row("02_failing_exercise").click()

      await expect(failingExerciseTab(page)).toBeVisible({
        timeout: 30_000,
      })
      await expect(page.locator(".explorer-folders-view")).toBeHidden()
    })

    await vsCodeTest.step("right-clicking the row offers the actions that apply", async () => {
      await sidebar.goto()
      await sidebar.row("02_failing_exercise").click({ button: "right" })

      for (const name of ["Open Exercise", "Run Tests", "Reveal in Explorer View"]) {
        await expect(menuItem(page, name)).toBeVisible()
      }
      await expect(menuItem(page, "Download Exercise")).toBeHidden()
      await expect(menuItem(page, "Cut")).toBeHidden()
    })

    await vsCodeTest.step("an action from the menu runs on that exercise", async () => {
      await chooseMenuItem(page, "Run Tests")

      await expect(sidePanel.getByRole("heading", { level: 1 })).toBeVisible({ timeout: 30_000 })
    })

    await vsCodeTest.step("the menu key opens the focused row's menu too", async () => {
      await sidebar.goto()
      await sidebar.row("01_passing_exercise").focus()

      await page.keyboard.press("ContextMenu")

      await expect(menuItem(page, "Run Tests")).toBeVisible()
      await page.keyboard.press("Escape")
      await expect(menuItem(page, "Run Tests")).toBeHidden()
    })

    await vsCodeTest.step("a part heading's menu collapses every part", async () => {
      await sidebar.partRow("Part 1").click({ button: "right" })

      await chooseMenuItem(page, "Collapse All Parts")

      await expect(sidebar.partRow("Part 1")).toHaveAttribute("aria-expanded", "false")
    })
  },
)

vsCodeTest(
  "clicking the status bar's exercise shows the sidebar on that exercise",
  async ({ page, webview }) => {
    const sidebar = new SidebarPage(page, webview)

    await vsCodeTest.step("open an exercise, then switch to the Explorer", async () => {
      await sidebar.goto()
      await sidebar.addNewCourse("Python Course")
      await sidebar.openCourseWorkspace()
      await sidebar.expandPart("Part 1")
      await sidebar.row("02_failing_exercise").click()
      await expect(failingExerciseTab(page)).toBeVisible({
        timeout: 30_000,
      })
      await page.keyboard.press("Control+Shift+E")
      await expect(page.locator(".explorer-folders-view")).toBeVisible()
    })

    await vsCodeTest.step(
      "the exercise's status bar item opens the sidebar on its row",
      async () => {
        await page
          .locator('[id="workbench.parts.statusbar"]')
          .getByRole("button", { name: /^TestMyCode exercise part01-02_failing_exercise/ })
          .click()

        await sidebar.expectCurrentExercise("02_failing_exercise")
        await expect(sidebar.row("02_failing_exercise")).toBeFocused()
        await expect(page.locator(".quick-input-widget")).toBeHidden()
      },
    )
  },
)
