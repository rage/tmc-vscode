import * as fs from "fs"
import { join } from "node:path"

import { expect } from "@playwright/test"

import { courseWorkspaceFolder, courseWorkspaceSettings } from "../courseWorkspace"
import { vsCodeTest } from "../fixtures"
import { ExplorerPage } from "../pages/explorer"
import { SidebarPage } from "../pages/sidebar"
import { TestResultsPage } from "../pages/test-results"
import { TmcPage } from "../pages/tmc"

vsCodeTest.use({ isCoursesMoocFiEnabled: true })

const COURSE = "Python Course"
const EXERCISE = "01_passing_exercise"
const EXERCISE_FILE = ["src", "passing_exercise.py"]
const EXERCISE_CONTENTS = "def hello()"

vsCodeTest(
  "unsaved changes to the course workspace file stop Run Tests, with the reason",
  async ({ page, userDataDir, webview }) => {
    const sidebar = new SidebarPage(page, webview)
    const explorerPage = new ExplorerPage(page)
    const tmc = new TmcPage(page, webview)
    const workspaceFolder = courseWorkspaceFolder(userDataDir)
    const workspaceFile = (): string | undefined =>
      fs.readdirSync(workspaceFolder).find((f) => f.endsWith(".code-workspace"))

    await vsCodeTest.step("open the exercise in its course workspace", async () => {
      await sidebar.goto()
      await sidebar.addNewCourse(COURSE)
      await sidebar.expandPart("Part 1")
      await sidebar.openExercise(EXERCISE)
      await expect
        .poll(() => courseWorkspaceSettings(userDataDir))
        .toMatchObject({ "editor.inlineSuggest.enabled": false })
      await explorerPage.openPath(EXERCISE_FILE)
      await expect(page.getByText(EXERCISE_CONTENTS)).toBeVisible()
    })

    const fileName = workspaceFile() as string

    await vsCodeTest.step(
      "leave the workspace file unsaved in an editor, and turn AI on in it on disk",
      async () => {
        await tmc.runPaletteCommand("Workspaces: Open Workspace Configuration File")
        await expect(page.getByRole("tab", { name: new RegExp(fileName) })).toBeVisible()
        await page.keyboard.type(" ")
        const path = join(workspaceFolder, fileName)
        const contents = JSON.parse(fs.readFileSync(path, "utf-8"))
        contents.settings["editor.inlineSuggest.enabled"] = true
        fs.writeFileSync(path, JSON.stringify(contents, null, 2))
      },
    )

    await vsCodeTest.step("Run Tests is refused with what to fix", async () => {
      const reason =
        "AI settings in the course workspace couldn't be applied: save or revert the changes" +
        ` to ${fileName} and try again.`
      // VS Code picks the on-disk change up asynchronously; a run that beat it would go ahead.
      await expect(async () => {
        await page.getByRole("tab", { name: "passing_exercise.py" }).click()
        await page
          .getByRole("toolbar", { name: "Editor actions" })
          .getByLabel("Run Tests", { exact: true })
          .click()
        await expect(tmc.notificationToast(reason)).toBeVisible({ timeout: 5_000 })
      }).toPass()
      await expect(
        page
          .locator(".notifications-toasts .notification-toast")
          .filter({ hasText: reason })
          .getByRole("button", { name: `Open ${fileName}` }),
      ).toBeVisible()
    })
  },
)

vsCodeTest(
  "a mooc course that allows AI keeps AI assistance on in its workspace",
  async ({ page, userDataDir, webview }) => {
    const sidebar = new SidebarPage(page, webview)
    const explorerPage = new ExplorerPage(page)
    const testResultsPage = new TestResultsPage(page, webview)
    // backend/mooc/fixtures.ts seeds this course's policy as full_use.
    const courseTitle = "MOOC Extra Course"

    await vsCodeTest.step("open an exercise in the course's workspace", async () => {
      await sidebar.goto()
      await sidebar.addNewMoocCourse(courseTitle)
      await sidebar.expandPart(courseTitle)
      await sidebar.openExercise("failing_exercise")
      await explorerPage.openPath(["src", "failing_exercise.py"])
      await expect(page.getByText("def hello()")).toBeVisible()
    })

    await vsCodeTest.step(
      "run its tests, which applies the course's AI settings first",
      async () => {
        await page.getByText("def hello()").click()
        await page
          .getByRole("toolbar", { name: "Editor actions" })
          .getByLabel("Run Tests", { exact: true })
          .click()
        await testResultsPage.open()
        await expect(testResultsPage.result("1 of 1 tests failed.").first()).toBeVisible()
      },
    )

    await vsCodeTest.step("the workspace file turns no AI setting off", async () => {
      const settings = courseWorkspaceSettings(userDataDir)
      expect(settings).toBeDefined()
      for (const section of [
        "chat.agent.enabled",
        "chat.disableAIFeatures",
        "chat.extensionTools.enabled",
        "editor.inlineSuggest.enabled",
      ]) {
        expect(settings).not.toHaveProperty([section])
      }
    })
  },
)

vsCodeTest(
  "a course workspace that turns AI off opens without the chat side bar",
  async ({ page, userDataDir, webview }) => {
    const sidebar = new SidebarPage(page, webview)
    const courseTitle = "MOOC Python Course"
    const sideBar = page.locator(".part.auxiliarybar")

    await vsCodeTest.step("add the course", async () => {
      await sidebar.goto()
      await sidebar.addNewMoocCourse(courseTitle)
    })

    await vsCodeTest.step("the course workspace never shows the chat side bar", async () => {
      await sidebar.blockButton("Open Course Workspace").click()
      // Newer VS Code opens chat in the secondary side bar of a workspace it has not seen, and
      // the window reloads under these reads, so they sample rather than wait.
      let openedAt: number | undefined
      let isSideBarSeen = false
      while (openedAt === undefined || Date.now() - openedAt < 5_000) {
        const isWorkspace = await page
          .title()
          .then((title) => title.includes("(Workspace)"))
          .catch(() => false)
        if (isWorkspace) {
          openedAt ??= Date.now()
          isSideBarSeen ||= await sideBar.isVisible().catch(() => false)
        }
        await new Promise((resolve) => {
          setTimeout(resolve, 100)
        })
      }
      expect(isSideBarSeen).toBe(false)
      expect(courseWorkspaceSettings(userDataDir)).toMatchObject({
        "editor.inlineSuggest.enabled": false,
      })
    })
  },
)
