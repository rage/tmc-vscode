import * as fs from "fs"
import { join } from "path"

import { expect } from "@playwright/test"
import type { Page } from "@playwright/test"

import { vsCodeTest } from "../fixtures"
import { AddCoursePage } from "../pages/add-course"
import { SidebarPage } from "../pages/sidebar"

// Adding a course from the add-course screen, from the tmc.mooc.fi side; the Command Palette
// keeps a quick pick as its fast path. The session comes from the tmc credentials the
// fixture seeds (fixtures.ts).

vsCodeTest("can add new course", async ({ page, webview }) => {
  const sidebar = new SidebarPage(page, webview)

  await vsCodeTest.step("open the sidebar, which offers adding a course", async () => {
    await sidebar.goto()
    await expect(
      sidebar.frame().getByRole("button", { name: "Add Course", exact: true }),
    ).toBeVisible({ timeout: 30_000 })
  })

  await vsCodeTest.step(
    "add the course from its organization on the add-course screen",
    async () => {
      const addCourse = await sidebar.openAddCourse()
      await addCourse.expandTmc()
      const organization = addCourse.card("Test Organization")
      await expect(organization).toBeVisible()
      await addCourse.addTmcCourse("Test Organization", "Python Course")
    },
  )

  await vsCodeTest.step("the sidebar shows the course, its part and exercises", async () => {
    await sidebar.expectCourse("Python Course")
    await expect(sidebar.partRow("Part 1")).toBeVisible()
    await sidebar.expandPart("Part 1")
    await sidebar.expectRowStatus("01_passing_exercise", "not started")
    await expect(sidebar.block()).toContainText("Continue with")
  })

  await vsCodeTest.step(
    "opening an exercise from its row downloads it and shows its code in the workspace",
    async () => {
      await sidebar.openExercise("01_passing_exercise")
      await expect(page.getByRole("tab", { name: /passing_exercise\.py/ })).toBeVisible()
      await expect(sidebar.row("01_passing_exercise")).toHaveAttribute("aria-current", "true")
      await sidebar.expectRowStatus("02_failing_exercise", "not started")
    },
  )

  await vsCodeTest.step("the screen shows the course as added, and opens it", async () => {
    const addCourse = await sidebar.openAddCourse()
    await addCourse.expandTmc()
    await addCourse
      .section("tmc.mooc.fi")
      .getByRole("button", { name: "Show courses of Test Organization" })
      .click()
    await addCourse.search("python course")
    const card = addCourse.card("Python Course")
    await expect(card).toContainText("Added")
    await card.getByRole("button", { name: "Open Python Course" }).click()
    await sidebar.expectCourse("Python Course")
  })
})

vsCodeTest("search narrows the organizations as it is typed", async ({ page, webview }) => {
  const sidebar = new SidebarPage(page, webview)
  await sidebar.goto()

  const addCourse = await sidebar.openAddCourse()
  await addCourse.expandTmc()
  await expect(addCourse.card("Test Organization")).toBeVisible()
  await addCourse.search("no such organization")

  await expect(addCourse.card("Test Organization")).toBeHidden()
  await expect(
    addCourse.section("tmc.mooc.fi").getByText("Nothing here matches “no such organization”."),
  ).toBeVisible()
})

/**
 * The palette lists a command by the context keys as they are when it opens, so this waits for
 * the view's Refresh Courses action, shown under the same activation keys.
 */
async function waitForActivation(page: Page): Promise<void> {
  const refresh = page
    .getByRole("toolbar", { name: "TestMyCode actions" })
    .getByRole("button", { name: "Refresh Courses", exact: true })
  await expect(refresh).toBeVisible({ timeout: 30_000 })
}

vsCodeTest(
  "the Command Palette's Add Course opens the Add Course screen",
  async ({ page, webview }) => {
    const sidebar = new SidebarPage(page, webview)
    await sidebar.goto()
    await waitForActivation(page)

    await sidebar.runPaletteCommand("TestMyCode: Add Course")
    const addCourse = new AddCoursePage(page, webview)
    await addCourse.expectShown()
    await addCourse.addTmcCourse("Test Organization", "Python Course")

    await sidebar.expectCourse("Python Course")
  },
)

vsCodeTest(
  "courses.mooc.fi courses are offered only once its experimental setting is on",
  async ({ page, userDataDir, webview }) => {
    const sidebar = new SidebarPage(page, webview)
    await sidebar.goto()

    const addCourse = await sidebar.openAddCourse()
    await expect(addCourse.card("Test Organization")).toBeVisible()
    await expect(addCourse.section("courses.mooc.fi")).toBeHidden()
    await expect(addCourse.webview.getByRole("button", { name: "More Actions" })).toBeHidden()

    const settingsFile = join(userDataDir, "User", "settings.json")
    const settings = JSON.parse(fs.readFileSync(settingsFile, "utf-8")) as Record<string, unknown>
    fs.writeFileSync(
      settingsFile,
      JSON.stringify({ ...settings, "testMyCode.experimental.coursesMoocFi": true }),
    )

    await expect(addCourse.section("courses.mooc.fi")).toBeVisible({ timeout: 30_000 })
  },
)
