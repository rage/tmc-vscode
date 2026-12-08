import { expect } from "@playwright/test"

import { MOCK_BACKEND_URL } from "../../backend/mockSession"
import { vsCodeTest } from "../fixtures"
import { MoocLoginPage } from "../pages/mooc-login"
import { SidebarPage } from "../pages/sidebar"

vsCodeTest.use({ isCoursesMoocFiEnabled: true })

// A session lost while the sidebar is on view is told there once, with one Log In, and in the
// status bar, never by notification. backend/mooc revokes the grant on request.

const COURSE_TITLE = "MOOC Python Course"

vsCodeTest(
  "a session lost in the sidebar shows one Log In there and no notification",
  async ({ page, webview }) => {
    const sidebar = new SidebarPage(page, webview)
    const login = new MoocLoginPage(page, webview)

    await sidebar.goto()
    await sidebar.addNewMoocCourse(COURSE_TITLE)
    const toasts = await login.recordToasts()

    const revoked = await fetch(`${MOCK_BACKEND_URL}/mooc-mock/revoke-grant`, { method: "POST" })
    expect(revoked.status).toBe(204)
    await sidebar.refresh()

    await expect(sidebar.notice(/logged out/i)).toBeVisible({ timeout: 30_000 })
    await expect(sidebar.frame().getByRole("button", { name: "Log In", exact: true })).toHaveCount(
      1,
    )
    await expect(sidebar.frame().getByRole("alert")).toHaveCount(0)
    await expect(sidebar.statusBarMessage("Logged Out")).toBeVisible()
    expect((await toasts()).filter((text) => /logged out/i.test(text))).toStrictEqual([])
  },
)
