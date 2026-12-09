import { join } from "node:path"

import type { Page } from "@playwright/test"

import type { SidebarPage } from "../pages/sidebar"

import { dirs } from "./harness"

const EXERCISE = "python3_simple"

export async function dumpTree(sidebar: SidebarPage): Promise<void> {
  const names = await sidebar
    .tree()
    .getByRole("treeitem")
    .evaluateAll((els) => els.map((e) => e.getAttribute("aria-label") ?? e.textContent))
  console.log("TREE:", JSON.stringify(names, null, 1))
}

export function exerciseDir(slug = "introduction-to-everything", exercise = EXERCISE): string {
  return join(dirs.projects, "vscode", "mooc", slug, exercise)
}

export async function toasts(page: Page): Promise<string[]> {
  return page.locator(".notifications-toasts .notification-toast").allTextContents()
}

/** Expands part rows until the row `name` is visible. */
export async function revealRow(page: Page, sidebar: SidebarPage, name: string): Promise<void> {
  const target = sidebar.row(name).first()
  for (let attempt = 0; attempt < 5 && !(await target.isVisible()); attempt++) {
    const collapsed = sidebar.tree().getByRole("treeitem", { expanded: false })
    const count = await collapsed.count()
    for (let i = 0; i < count; i++) {
      await collapsed.nth(i).click()
      await page.waitForTimeout(500)
      if (await target.isVisible()) return
    }
  }
}
