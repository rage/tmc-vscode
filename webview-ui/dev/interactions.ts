import type { Page } from "@playwright/test"
import { expect } from "@playwright/test"

/** What a scenario's screenshot and a11y check see after it loads: a menu or popover opened. */
export const INTERACTIONS: Record<string, (page: Page) => Promise<void>> = {
  "sidebar/more-menu": async (page) => {
    await page.getByRole("button", { name: "More Actions" }).click()
  },
  "sidebar/course-picker": async (page) => {
    await page.getByRole("button", { name: "Ohjelmoinnin perusteet 2027", exact: true }).click()
    await expect(page.getByRole("listbox", { name: "Courses" })).toBeVisible()
  },
}
