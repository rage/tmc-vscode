import { readFileSync } from "node:fs"
import { join } from "node:path"

import type { BrowserContext, Page } from "@playwright/test"
import { expect, test } from "@playwright/test"

// `pnpm run test:visual` builds this with `vite build --config dev/vite.config.ts` first.
const HARNESS_DIST = join(import.meta.dirname, "..", "dev", "dist")
const SCENARIO_IDS = JSON.parse(
  readFileSync(join(HARNESS_DIST, "scenarios.json"), "utf8"),
) as string[]
const ORIGIN = "http://harness.test"

const THEMES = {
  light: "Light Modern",
  dark: "Dark Modern",
  hc: "Default High Contrast",
  hcLight: "Default High Contrast Light",
  light2026: "Light 2026",
  dark2026: "Dark 2026",
} as const

// The themes name system-ui and Droid Sans Mono, which differ from machine to machine.
const PINNED_FONTS = `
  html {
    --vscode-font-family: "DejaVu Sans", sans-serif !important;
    --vscode-editor-font-family: "DejaVu Sans Mono", monospace !important;
  }
`

async function serveHarness(context: BrowserContext): Promise<void> {
  await context.route(`${ORIGIN}/**`, async (route) => {
    const { pathname } = new URL(route.request().url())
    try {
      await route.fulfill({ path: join(HARNESS_DIST, pathname) })
    } catch {
      await route.fulfill({ status: 404 })
    }
  })
}

test.use({
  viewport: { width: 800, height: 600 },
  deviceScaleFactor: 1,
  locale: "en-US",
  timezoneId: "Europe/Helsinki",
})

/** Widths of an editor group in a narrow window, where columns give way. */
const NARROW_WIDTHS = [215, 330]
const NARROW_SCENARIO_IDS = [
  "course-details/mooc-in-workspace",
  "course-details/mooc-submission-rules",
  "add-course/courses",
]

/** The sidebar's webview in a 1000px-high window; the other panels fill an editor group. */
const SIDEBAR_VIEWPORT = { width: 340, height: 900 }
const SIDEBAR_VIEWPORTS: Record<string, { width: number; height: number }> = {
  "sidebar/short-window": { width: 340, height: 650 },
}
const SIDEBAR_NARROW_WIDTH = 280
const SIDEBAR_NARROW_SCENARIO_IDS = ["sidebar/course-workspace"]

/** What a scenario's screenshot shows after it loads: a menu or popover opened. */
const INTERACTIONS: Record<string, (page: Page) => Promise<void>> = {
  "sidebar/more-menu": async (page) => {
    await page.getByRole("button", { name: "More Actions" }).click()
  },
  "sidebar/course-picker": async (page) => {
    await page.getByRole("button", { name: "Ohjelmoinnin perusteet 2027", exact: true }).click()
    await expect(page.getByRole("listbox", { name: "Courses" })).toBeVisible()
  },
}

function viewportOf(scenarioId: string): { width: number; height: number } | undefined {
  return scenarioId.startsWith("sidebar/")
    ? (SIDEBAR_VIEWPORTS[scenarioId] ?? SIDEBAR_VIEWPORT)
    : undefined
}

for (const scenarioId of SCENARIO_IDS) {
  for (const [themeKey, themeId] of Object.entries(THEMES)) {
    test(`${scenarioId} in ${themeId}`, async ({ context, page }) => {
      const viewport = viewportOf(scenarioId)
      if (viewport) {
        await page.setViewportSize(viewport)
      }
      await page.clock.setFixedTime(new Date("2026-10-01T09:00:00Z"))
      await serveHarness(context)
      const query = new URLSearchParams({ scenario: scenarioId, theme: themeId, reduceMotion: "1" })
      await page.goto(`${ORIGIN}/frame.html?${query}`)
      await page.addStyleTag({ content: PINNED_FONTS })
      await expect(page.getByRole("heading", { level: 1 })).toBeVisible()
      await page.evaluate(() => document.fonts.ready)
      await INTERACTIONS[scenarioId]?.(page)
      await expect(page).toHaveScreenshot(`${scenarioId.replace("/", "--")}-${themeKey}.png`, {
        fullPage: true,
        animations: "disabled",
        caret: "hide",
      })
    })
  }
}

for (const scenarioId of NARROW_SCENARIO_IDS) {
  for (const width of NARROW_WIDTHS) {
    for (const [themeKey, themeId] of Object.entries(THEMES)) {
      test(`${scenarioId} at ${width}px in ${themeId}`, async ({ context, page }) => {
        await page.setViewportSize({ width, height: 600 })
        await page.clock.setFixedTime(new Date("2026-10-01T09:00:00Z"))
        await serveHarness(context)
        const query = new URLSearchParams({
          scenario: scenarioId,
          theme: themeId,
          reduceMotion: "1",
        })
        await page.goto(`${ORIGIN}/frame.html?${query}`)
        await page.addStyleTag({ content: PINNED_FONTS })
        await expect(page.getByRole("heading", { level: 1 })).toBeVisible()
        await page.evaluate(() => document.fonts.ready)
        await expect(page).toHaveScreenshot(
          `${scenarioId.replace("/", "--")}-${width}px-${themeKey}.png`,
          { fullPage: true, animations: "disabled", caret: "hide" },
        )
      })
    }
  }
}

for (const scenarioId of SIDEBAR_NARROW_SCENARIO_IDS) {
  for (const [themeKey, themeId] of Object.entries(THEMES)) {
    test(`${scenarioId} at ${SIDEBAR_NARROW_WIDTH}px in ${themeId}`, async ({ context, page }) => {
      await page.setViewportSize({ ...SIDEBAR_VIEWPORT, width: SIDEBAR_NARROW_WIDTH })
      await page.clock.setFixedTime(new Date("2026-10-01T09:00:00Z"))
      await serveHarness(context)
      const query = new URLSearchParams({ scenario: scenarioId, theme: themeId, reduceMotion: "1" })
      await page.goto(`${ORIGIN}/frame.html?${query}`)
      await page.addStyleTag({ content: PINNED_FONTS })
      await expect(page.getByRole("heading", { level: 1 })).toBeVisible()
      await page.evaluate(() => document.fonts.ready)
      await expect(page).toHaveScreenshot(
        `${scenarioId.replace("/", "--")}-${SIDEBAR_NARROW_WIDTH}px-${themeKey}.png`,
        { fullPage: true, animations: "disabled", caret: "hide" },
      )
    })
  }
}
