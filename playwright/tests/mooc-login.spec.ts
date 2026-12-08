import { expect } from "@playwright/test"

import { MOCK_BACKEND_URL, mockUserCode } from "../../backend/mockSession"
import { vsCodeTest } from "../fixtures"
import { AddCoursePage } from "../pages/add-course"
import { MoocLoginPage } from "../pages/mooc-login"
import { SidebarPage } from "../pages/sidebar"

vsCodeTest.use({ isCoursesMoocFiEnabled: true })

// E2E of the courses.mooc.fi device-flow login screen. The mock's default client approves
// five seconds after the code is issued.
//
// The fixture seeds tmc credentials, so the sidebar offers no Log In; these specs reach the
// device flow through the add-course screen, which offers it while mooc credentials are missing.

vsCodeTest(
  "an approved login goes back to the add-course screen, listing the enrolled courses",
  async ({ page, webview }) => {
    const sidebar = new SidebarPage(page, webview)
    const loginScreen = new MoocLoginPage(page, webview)

    await sidebar.goto()
    await sidebar.startMoocLogin()

    await expect(sidebar.statusBarMessage("Logged in.")).toBeVisible()
    const addCourse = new AddCoursePage(page, webview)
    await addCourse.expectShown()
    await expect(addCourse.card("MOOC Python Course")).toBeVisible()
    // A modal stays until answered, so with the flow over, none was ever raised.
    await expect(loginScreen.modalDialog()).toHaveCount(0)
  },
)

vsCodeTest.describe(() => {
  vsCodeTest.use({ moocClientId: "mooc-mock-deny" })

  vsCodeTest("a denied login says so and offers Try Again", async ({ page, webview }) => {
    const sidebar = new SidebarPage(page, webview)
    const loginScreen = new MoocLoginPage(page, webview)

    await sidebar.goto()
    await sidebar.startMoocLogin()

    await expect(loginScreen.failure("Login denied")).toBeVisible({ timeout: 30_000 })
    await expect(sidebar.notificationToast("denied")).toHaveCount(0)
    await loginScreen.button("Try Again").click()
    await loginScreen.expectWaiting(2)
  })
})

vsCodeTest.describe(() => {
  vsCodeTest.use({ moocClientId: "mooc-mock-expired" })

  vsCodeTest("an expired code says so and offers Try Again", async ({ page, webview }) => {
    const sidebar = new SidebarPage(page, webview)
    const loginScreen = new MoocLoginPage(page, webview)

    await sidebar.goto()
    await sidebar.startMoocLogin()

    await expect(loginScreen.failure("Login code expired")).toBeVisible({ timeout: 30_000 })
    await expect(loginScreen.button("Try Again")).toBeVisible()
  })
})

vsCodeTest.describe(() => {
  vsCodeTest.use({ moocClientId: "mooc-mock-unavailable" })

  vsCodeTest(
    "a server error says the server failed, not the connection",
    async ({ page, webview }) => {
      const sidebar = new SidebarPage(page, webview)
      const loginScreen = new MoocLoginPage(page, webview)

      await sidebar.goto()
      await sidebar.startMoocLogin()

      await expect(loginScreen.failure("The server ran into a problem")).toBeVisible({
        timeout: 30_000,
      })
      await expect(
        loginScreen.webview.getByText("The server ran into a problem. Try again later."),
      ).toBeVisible()
      await expect(loginScreen.webview.getByText("Check your internet connection")).toHaveCount(0)
      await expect(loginScreen.button("Show Details")).toBeVisible()
    },
  )
})

// This mock client id never approves, so the login waits until it is cancelled.
vsCodeTest.describe(() => {
  vsCodeTest.use({ moocClientId: "mooc-mock-never" })

  vsCodeTest(
    "shows the code and opens the approval page only on request",
    async ({ page, webview, openedExternalUrls }) => {
      const sidebar = new SidebarPage(page, webview)
      const loginScreen = new MoocLoginPage(page, webview)

      await sidebar.goto()
      await sidebar.startMoocLogin()

      await loginScreen.expectWaiting()
      await expect(loginScreen.webview.getByText(`${MOCK_BACKEND_URL}/oauth_device`)).toBeVisible()
      expect(await openedExternalUrls()).toStrictEqual([])
      await loginScreen.button("Open MOOC.fi").click()
      await expect
        .poll(openedExternalUrls)
        .toStrictEqual([`${MOCK_BACKEND_URL}/oauth_device?user_code=${mockUserCode(1)}`])
    },
  )

  // Cancel-then-retry must start a clean attempt, unaffected by the killed one ending late.
  vsCodeTest(
    "Cancel closes the screen, and a retry starts a clean login",
    async ({ page, webview }) => {
      const sidebar = new SidebarPage(page, webview)
      const loginScreen = new MoocLoginPage(page, webview)

      await sidebar.goto()
      await sidebar.startMoocLogin()
      await loginScreen.expectWaiting(1)
      const shownToasts = await loginScreen.recordToasts()

      await vsCodeTest.step("cancel the pending login", async () => {
        await loginScreen.button("Cancel").click()
        await expect(page.getByRole("tab", { name: /^Log In/ })).toHaveCount(0)
      })

      await vsCodeTest.step("retry lands on a fresh code with no error", async () => {
        await sidebar.startMoocLogin()
        await loginScreen.expectWaiting(2)
        // By now the killed attempt has long ended, so any toast it caused was shown.
        const errors = (await shownToasts()).filter((text) => /login|failed/i.test(text))
        expect(errors).toStrictEqual([])
        await expect(loginScreen.failure("Login failed")).toHaveCount(0)
      })

      await vsCodeTest.step("closing the screen's tab cancels the login too", async () => {
        const tab = page.getByRole("tab", { name: /^Log In/ })
        await tab.hover()
        await tab.getByRole("button", { name: /^Close/ }).click()
        await expect(tab).toHaveCount(0)
        await sidebar.startMoocLogin()
        await loginScreen.expectWaiting(3)
      })
    },
  )
})

// A brand-new user has no credentials, so the sidebar's first-run screen offers Log In.
vsCodeTest.describe(() => {
  vsCodeTest.use({ seedTmcCredentials: false })

  vsCodeTest(
    "the sidebar's first-run Log In opens the login screen, which goes on to adding a course",
    async ({ page, webview }) => {
      const sidebar = new SidebarPage(page, webview)
      const loginScreen = new MoocLoginPage(page, webview)

      await sidebar.goto()
      await expect(sidebar.firstRunLogIn()).toBeVisible({ timeout: 30_000 })
      await loginScreen.gotoFromSidebar()
      await expect(loginScreen.statusBarMessage("Logged in.")).toBeVisible()
      await new AddCoursePage(page, webview).expectShown()
    },
  )

  vsCodeTest(
    "Log Out in the sidebar leaves a course with a Log In notice",
    async ({ page, webview }) => {
      const sidebar = new SidebarPage(page, webview)
      const loginScreen = new MoocLoginPage(page, webview)

      await loginScreen.gotoFromSidebar()
      await expect(loginScreen.statusBarMessage("Logged in.")).toBeVisible()
      await new AddCoursePage(page, webview).addMoocCourse("MOOC Python Course")
      await sidebar.expectCourse("MOOC Python Course")

      await sidebar.logOut()

      await expect(sidebar.notice("Log In")).toBeVisible({ timeout: 30_000 })
    },
  )

  vsCodeTest("the account shows in the Accounts menu once logged in", async ({ page, webview }) => {
    vsCodeTest.skip(
      process.platform === "darwin",
      "macOS shows the Accounts menu as a native menu, outside the page",
    )
    const loginScreen = new MoocLoginPage(page, webview)

    await loginScreen.gotoFromSidebar()
    await expect(loginScreen.statusBarMessage("Logged in.")).toBeVisible()

    await page.getByRole("button", { name: "Accounts" }).click()
    await expect(page.getByRole("menuitem", { name: /courses\.mooc\.fi/ })).toBeVisible()
  })
})
