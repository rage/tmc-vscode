import { expect } from "@playwright/test"
import type { FrameLocator, Locator, Page } from "@playwright/test"

import { VSCODE_TEST_VERSION } from "../../config"
import { vsCodeTest } from "../fixtures"
import { ExplorerPage } from "../pages/explorer"
import { SidebarPage } from "../pages/sidebar"
import { TmcPage } from "../pages/tmc"

vsCodeTest.use({ isCoursesMoocFiEnabled: true })

const COURSE = "Python Course"
const FIRST_EXERCISE = "01_passing_exercise"
const SECOND_EXERCISE = "02_failing_exercise"
const MOOC_COURSE = "MOOC Python Course"
const MOOC_EXERCISE = "passing_exercise"
const RESTRICTED_MESSAGE = "Trust this course workspace to run tests, submit and get help."
const WORKSPACE_QUESTION = "Do you trust the authors of the files in this workspace?"
const FOLDER_QUESTION = "Do you trust the authors of the files in this folder?"

/**
 * Whether VS Code asks for trust on startup: `security.workspace.trust.startupPrompt`
 * defaults to `once` before 1.137 and `never` from it on.
 */
const isAskedOnStartup =
  VSCODE_TEST_VERSION !== "stable" &&
  VSCODE_TEST_VERSION.localeCompare("1.137.0", undefined, { numeric: true }) < 0

vsCodeTest.use({ isWorkspaceTrustEnabled: true })

/** The results screen's heading after an all-passing local run. */
function passedLocally(page: Page, webview: FrameLocator): Locator {
  return new TmcPage(page, webview)
    .getSidePanel()
    .getByRole("heading", { name: "Tests pass on your computer" })
}

function toast(page: Page, text: string | RegExp): Locator {
  return page.locator(".notifications-toasts .notification-toast").filter({ hasText: text })
}

function dialog(page: Page): Locator {
  return page.locator(".monaco-dialog-box")
}

/** Restricted Mode's indicator in the status bar. */
function restrictedModeIndicator(page: Page): Locator {
  return page.locator(".statusbar").getByText("Restricted Mode")
}

/** Answers the dialog asking `question` with its button `button`, and checks that it closed. */
async function answer(page: Page, question: string | RegExp, button: string): Promise<void> {
  const asking = dialog(page).filter({ hasText: question })
  await expect(asking).toBeVisible({ timeout: 30_000 })
  await asking.getByRole("button", { name: button, exact: true }).click()
  await expect(asking).toBeHidden()
}

/**
 * Runs `open`, which opens a course's workspace, and answers each trust question as it opens
 * untrusted: VS Code's startup question where it asks one, else TestMyCode's and then VS Code's.
 */
async function openCourseWorkspace(
  page: Page,
  courseTitle: string,
  isTrusted: boolean,
  open: () => Promise<void>,
): Promise<void> {
  await open()
  if (isAskedOnStartup) {
    await answer(
      page,
      WORKSPACE_QUESTION,
      isTrusted ? "Yes, I trust the authors" : "No, I don't trust the authors",
    )
  } else {
    const question = `Trust ${courseTitle} to run tests and submit`
    if (isTrusted) {
      await answer(page, question, "Trust Course Workspace")
      await answer(page, WORKSPACE_QUESTION, "Trust Workspace & Continue")
    } else {
      await answer(page, question, "Cancel")
    }
  }
  await expectNoFurtherDialog(page)
  await expect(restrictedModeIndicator(page)).toBeVisible({ visible: !isTrusted })
}

/** Checks that no further dialog comes up, as a late request would show a second one. */
async function expectNoFurtherDialog(page: Page): Promise<void> {
  // oxlint-disable-next-line playwright/no-wait-for-timeout -- only waiting out the time a late request would take shows that no second question follows
  await page.waitForTimeout(4000)
  await expect(dialog(page)).toBeHidden()
}

vsCodeTest(
  "a course workspace asks for trust as it opens, and again for each exercise downloaded in it",
  async ({ page, webview }) => {
    const sidebar = new SidebarPage(page, webview)

    await vsCodeTest.step("open the course workspace and trust it", async () => {
      await sidebar.goto()
      await sidebar.addNewCourse(COURSE)
      await openCourseWorkspace(page, COURSE, true, () =>
        sidebar.blockButton("Open Course Workspace").click(),
      )
    })

    await vsCodeTest.step("a newly downloaded exercise asks for trust of its own", async () => {
      await sidebar.goto()
      await sidebar.expandPart("Part 1")
      await sidebar.row(SECOND_EXERCISE).click()
      await answer(page, FOLDER_QUESTION, "Yes")
      await sidebar.expectCurrentExercise(SECOND_EXERCISE)
      const explorer = new ExplorerPage(page)
      const folder = page
        .locator(".explorer-folders-view")
        .getByText(new RegExp(`${SECOND_EXERCISE}$`))
      await expect(async () => {
        await explorer.show()
        await expect(folder).toBeVisible({ timeout: 2000 })
      }).toPass()
      await expect(restrictedModeIndicator(page)).toBeHidden()
    })

    await vsCodeTest.step("runs tests without a reload", async () => {
      await sidebar.goto()
      await sidebar.row(FIRST_EXERCISE).click()
      await sidebar.expectCurrentExercise(FIRST_EXERCISE)
      await sidebar.blockButton("Run Tests").click()
      await expect(passedLocally(page, webview)).toBeVisible()
    })

    await vsCodeTest.step("a second course's workspace asks again", async () => {
      // VS Code 1.100 as an extension development host sometimes closes the window it switches
      // from one course workspace to another, whatever is answered and whenever.
      if (isAskedOnStartup) {
        return
      }
      await sidebar.goto()
      await sidebar.addNewMoocCourse(MOOC_COURSE)
      await sidebar.expandPart("Exercises")
      await openCourseWorkspace(page, MOOC_COURSE, true, () => sidebar.row(MOOC_EXERCISE).click())
      // The window reloaded into the course workspace, named after its file.
      await expect(page).toHaveTitle(/\(mooc\)/)
      await sidebar.goto()
      await sidebar.expectCurrentExercise(MOOC_EXERCISE)
      await sidebar.blockButton("Run Tests").click()
      await expect(passedLocally(page, webview)).toBeVisible()
    })
  },
)

vsCodeTest(
  "a course workspace left untrusted keeps the sidebar, and asks again on Run Tests",
  async ({ page, webview }) => {
    const sidebar = new SidebarPage(page, webview)

    await vsCodeTest.step("open the course workspace and decline to trust it", async () => {
      await sidebar.goto()
      await sidebar.addNewCourse(COURSE)
      await openCourseWorkspace(page, COURSE, false, () =>
        sidebar.blockButton("Open Course Workspace").click(),
      )
    })

    await vsCodeTest.step("an untrusted workspace keeps the sidebar, and says why", async () => {
      await sidebar.goto()
      await expect(sidebar.notice(/Trust this course workspace/)).toBeVisible()
      await expect(
        sidebar
          .notice(/Trust this course workspace/)
          .getByRole("button", { name: "Trust Workspace" }),
      ).toBeVisible()
      await sidebar.expandPart("Part 1")
      await sidebar.row(FIRST_EXERCISE).click()
      await sidebar.expectCurrentExercise(FIRST_EXERCISE)
    })

    await vsCodeTest.step("Run Tests asks for trust, and runs once trusted", async () => {
      await sidebar.blockButton("Run Tests").click()
      const refusal = toast(page, RESTRICTED_MESSAGE)
      await refusal.getByRole("button", { name: "Trust Course Workspace" }).click()
      await answer(page, WORKSPACE_QUESTION, "Trust Workspace & Continue")
      await expect(passedLocally(page, webview)).toBeVisible()
      await expect(restrictedModeIndicator(page)).toBeHidden()
    })
  },
)

vsCodeTest(
  "a submit refused in Restricted Mode is sent only when asked again once trusted",
  async ({ page, webview }) => {
    const sidebar = new SidebarPage(page, webview)

    await vsCodeTest.step("open the course workspace and decline to trust it", async () => {
      await sidebar.goto()
      await sidebar.addNewCourse(COURSE)
      await openCourseWorkspace(page, COURSE, false, () =>
        sidebar.blockButton("Open Course Workspace").click(),
      )
    })

    await vsCodeTest.step("trusting after a refused submit asks before submitting", async () => {
      await sidebar.goto()
      await sidebar.expandPart("Part 1")
      await sidebar.row(FIRST_EXERCISE).click()
      await sidebar.expectCurrentExercise(FIRST_EXERCISE)
      await sidebar.blockButton("Submit").click()
      const refusal = toast(page, RESTRICTED_MESSAGE)
      await refusal.getByRole("button", { name: "Trust Course Workspace" }).click()
      await answer(page, WORKSPACE_QUESTION, "Trust Workspace & Continue")
      const offer = toast(page, new RegExp(`Submit \\S*${FIRST_EXERCISE} now\\?`))
      const result = new TmcPage(page, webview)
        .getSidePanel()
        .getByRole("heading", { name: "Passed", exact: true })
      await expect(offer).toBeVisible()
      await expect(result).toBeHidden()
      await offer.getByRole("button", { name: "Submit", exact: true }).click()
      await expect(result).toBeVisible({ timeout: 30_000 })
    })
  },
)
