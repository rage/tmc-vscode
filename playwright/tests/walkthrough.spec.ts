import { expect } from "@playwright/test"
import type { Locator, Page } from "@playwright/test"

import { vsCodeTest } from "../fixtures"
import { AddCoursePage } from "../pages/add-course"
import { MoocLoginPage } from "../pages/mooc-login"
import { QuickPickPage } from "../pages/quick-pick"
import { SidebarPage } from "../pages/sidebar"
import { TmcPage } from "../pages/tmc"

function walkthroughStep(page: Page, title: string): Locator {
  // Titles such as "Submit" also occur in other steps' text, so match the title alone.
  return page
    .locator(".getting-started-step")
    .filter({ has: page.locator(".step-title").getByText(title, { exact: true }) })
    .first()
}

// Every test starts from an empty profile, which activation treats as a fresh install.
vsCodeTest("a fresh install opens the walkthrough", async ({ page, webview }) => {
  const tmcPage = new TmcPage(page, webview)

  await tmcPage.openMenu()

  await tmcPage.expectWalkthroughShown()
})

// The fixture's stored session exists before VS Code first shows the walkthrough.
vsCodeTest("a session from before the walkthrough ticks off Log in", async ({ page, webview }) => {
  await new TmcPage(page, webview).openMenu()

  const logIn = walkthroughStep(page, "Log In")
  await expect(logIn.locator(".codicon-getting-started-step-checked")).toBeVisible()
})

vsCodeTest.describe(() => {
  vsCodeTest.use({ seedTmcCredentials: false, isCoursesMoocFiEnabled: true })

  vsCodeTest(
    "logging in from the walkthrough goes on to the add-course screen, then the sidebar",
    async ({ page, webview }) => {
      const courseTitle = "MOOC Python Course"
      await new TmcPage(page, webview).openMenu()
      const logIn = walkthroughStep(page, "Log In")
      // The step's button does nothing until the extension has activated, which its status
      // bar item shows.
      await expect(
        page
          .locator('[id="workbench.parts.statusbar"]')
          .getByRole("button", { name: /not logged in/ }),
      ).toBeVisible({ timeout: 30_000 })
      await logIn.getByRole("button", { name: "Log In", exact: true }).click()

      const addCourse = new AddCoursePage(page, webview)
      await addCourse.expectShown()
      await addCourse.addMoocCourse(courseTitle)
      const sidebar = new SidebarPage(page, webview)
      await sidebar.goto()
      await sidebar.expectCourse(courseTitle)
    },
  )

  vsCodeTest("the Add Course step opens the add-course screen", async ({ page, webview }) => {
    const loginScreen = new MoocLoginPage(page, webview)
    await loginScreen.gotoFromSidebar()
    await expect(loginScreen.statusBarMessage("Logged in.")).toBeVisible()
    const addCourseTab = page.getByRole("tab", { name: /^Add Course/ })
    await addCourseTab.hover()
    await addCourseTab.getByRole("button", { name: /^Close/ }).click()

    await loginScreen.runPaletteCommand("TestMyCode: Get Started")
    const step = walkthroughStep(page, "Add Course")
    await step.click()
    await step.getByRole("button", { name: "Add Course", exact: true }).click()

    await new AddCoursePage(page, webview).expectShown()
  })
})

vsCodeTest(
  "running tests and submitting from the results screen tick off their walkthrough steps",
  async ({ page, webview }) => {
    const sidebar = new SidebarPage(page, webview)
    const course = "Python Course"
    const exercise = "01_passing_exercise"

    await vsCodeTest.step("open an exercise, which opens the course workspace", async () => {
      await sidebar.goto()
      await sidebar.addNewCourse(course)
      await sidebar.expandPart("Part 1")
      await sidebar.openExercise(exercise)
    })

    await vsCodeTest.step("run the tests and submit from the results screen", async () => {
      await sidebar.goto()
      await sidebar.blockButton("Run Tests").click()
      const sidePanel = new TmcPage(page, webview).getSidePanel()
      await expect(
        sidePanel.getByRole("heading", { name: "Tests pass on your computer" }),
      ).toBeVisible()
      await sidePanel.getByRole("button", { name: "Submit", exact: true }).click()
      await expect(sidePanel.getByRole("heading", { name: "Passed", exact: true })).toBeVisible({
        timeout: 30_000,
      })
    })

    await vsCodeTest.step(
      "the walkthrough has both steps ticked, also in a new window",
      async () => {
        // A window opened later, as a course workspace's is, knows the milestones only from storage.
        await sidebar.reloadingWindow(() => sidebar.runPaletteCommand("Developer: Reload Window"))
        await sidebar.goto()
        await sidebar.expectCourse(course)
        await sidebar.runPaletteCommand("TestMyCode: Get Started")
        await sidebar.expectWalkthroughShown()
        for (const step of ["Run Tests", "Submit"]) {
          await expect(
            walkthroughStep(page, step).locator(".codicon-getting-started-step-checked"),
          ).toBeVisible()
        }
        // It opens on the step left to do, not on Log In with its button.
        await expect(walkthroughStep(page, "Get Help")).toHaveClass(/\bexpanded\b/)
        await expect(
          walkthroughStep(page, "Log In").getByRole("button", { name: "Log In", exact: true }),
        ).toBeHidden()
      },
    )
  },
)

// The walkthrough tab is no exercise file, and a button passes no course, so a step's button
// must not need either.
vsCodeTest(
  "the exercise steps' buttons show the sidebar and open the exercise to continue with",
  async ({ page, webview }) => {
    const sidebar = new SidebarPage(page, webview)
    const quickPick = new QuickPickPage(page)
    const course = "Python Course"
    const errorToasts = page.locator(".notifications-toasts .codicon-error")
    const runTests = page
      .getByRole("toolbar", { name: "Editor actions" })
      .getByLabel("Run Tests", { exact: true })

    async function clickStepButton(step: string, button: string): Promise<void> {
      await sidebar.runPaletteCommand("TestMyCode: Get Started")
      await walkthroughStep(page, step).click()
      await walkthroughStep(page, step).getByRole("button", { name: button, exact: true }).click()
    }

    await vsCodeTest.step("Download and Open Exercises shows the sidebar", async () => {
      await sidebar.goto()
      await sidebar.addNewCourse(course)
      await sidebar.runPaletteCommand("View: Close Primary Side Bar")
      await expect(sidebar.courseDropdown()).toBeHidden()

      await clickStepButton("Download and Open Exercises", "Show the Sidebar")

      await sidebar.expectCourse(course)
      await quickPick.expectClosed()
      await expect(errorToasts).toHaveCount(0)
    })

    await vsCodeTest.step("open an exercise, which opens the course workspace", async () => {
      await sidebar.goto()
      await sidebar.expandPart("Part 1")
      await sidebar.openExercise("01_passing_exercise")
    })

    for (const step of ["Run Tests", "Submit"]) {
      await vsCodeTest.step(`${step} opens the exercise to continue with`, async () => {
        await sidebar.runPaletteCommand("View: Close All Editors")
        await expect(runTests).toBeHidden()

        await clickStepButton(step, "Continue with an Exercise")

        await expect(runTests).toBeVisible()
        await quickPick.expectClosed()
        await expect(errorToasts).toHaveCount(0)
      })
    }
  },
)
