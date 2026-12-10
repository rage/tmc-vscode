import { expect, selectors } from "@playwright/test"
import type { FrameLocator, Locator, Page } from "@playwright/test"

const MAX_ACTIVATION_CLICKS = 3
const ACTIVATION_TIMEOUT_MS = 10_000

// A target in a webview frame VS Code has not created yet throws on query: "not visible yet".
async function isVisibleNow(target: Locator): Promise<boolean> {
  try {
    return await target.isVisible()
  } catch {
    return false
  }
}

/**
 * Clicks `trigger` until `target`, or any of several targets, becomes visible, at most
 * {@link MAX_ACTIVATION_CLICKS} times.
 *
 * VS Code renders the activity bar entry and tree view before the extension host
 * has activated, and an early click opens nothing silently, so it is retried
 * against its outcome. `description` is suffixed with "after N clicks" in the
 * failure message; phrase it as "the X did not open".
 */
export async function clickUntilVisible(
  trigger: Locator,
  target: Locator | Locator[],
  description: string,
): Promise<void> {
  const targets = Array.isArray(target) ? target : [target]
  const isAnyVisible = async (): Promise<boolean> =>
    (await Promise.all(targets.map((each) => isVisibleNow(each.first())))).includes(true)
  await trigger.waitFor()
  let remainingClicks = MAX_ACTIVATION_CLICKS
  await expect
    .poll(
      async () => {
        // A trigger its own first click removed would hold a retry click until the poll times out.
        if (!(await isAnyVisible()) && remainingClicks > 0 && (await isVisibleNow(trigger))) {
          remainingClicks--
          await trigger.click()
        }
        return isAnyVisible()
      },
      {
        timeout: ACTIVATION_TIMEOUT_MS,
        message: `${description} after ${MAX_ACTIVATION_CLICKS} clicks`,
      },
    )
    .toBe(true)
}

/**
 * Waits for `target`, inside a webview, to be visible. A plain wait fails at once when VS Code
 * replaces the webview's frame on document reload.
 */
export async function expectVisibleInWebview(target: Locator, timeout = 30_000): Promise<void> {
  await expect(async () => {
    await expect(target).toBeVisible({ timeout: 5_000 })
  }).toPass({ timeout })
}

const SIDEBAR_OPEN_TIMEOUT_MS = 30_000

/**
 * The selector engine behind {@link SIDEBAR_WEBVIEW_SELECTOR} and {@link PANEL_WEBVIEW_SELECTOR}.
 * Nothing on a webview's frame says whether it is a view or an editor panel on every VS Code
 * version: 1.149 marks a view only in the URL of its first frame, and re-creates the frame on
 * reshow without it. So a frame is the sidebar's when it lies over the side bar.
 */
function webviewSelectorEngine(): {
  query: (root: ParentNode, surface: string) => Element | null
  queryAll: (root: ParentNode, surface: string) => Element[]
} {
  // oxlint-disable-next-line unicorn/consistent-function-scoping -- Playwright serializes only this function into the page
  const queryAll = (root: ParentNode, surface: string): Element[] => {
    const sideBar = document
      .querySelector('[id="workbench.parts.sidebar"]')
      ?.getBoundingClientRect()
    const isOverSideBar = (frame: Element): boolean => {
      const box = frame.getBoundingClientRect()
      const x = box.left + box.width / 2
      const y = box.top + box.height / 2
      return (
        sideBar !== undefined &&
        box.width > 0 &&
        x >= sideBar.left &&
        x <= sideBar.right &&
        y >= sideBar.top &&
        y <= sideBar.bottom
      )
    }
    return [
      ...root.querySelectorAll('iframe.webview.ready[src*="extensionId=moocfi.test-my-code"]'),
    ].filter((frame) => isOverSideBar(frame) === (surface === "sidebar"))
  }
  return { query: (root, surface) => queryAll(root, surface)[0] ?? null, queryAll }
}

let webviewSelectorsRegistered: Promise<void> | undefined

/** Registers the engine the webview selectors use; await it before launching VS Code. */
export function registerWebviewSelectors(): Promise<void> {
  webviewSelectorsRegistered ??= selectors.register("tmc-webview", webviewSelectorEngine)
  return webviewSelectorsRegistered
}

/** This extension's webview frames in editor panels, shown or hidden. */
export const PANEL_WEBVIEW_SELECTOR = "tmc-webview=panel"

/** The sidebar's webview frame. */
export const SIDEBAR_WEBVIEW_SELECTOR = "tmc-webview=sidebar"

export class TmcPage {
  public constructor(
    public readonly page: Page,
    public readonly webview: FrameLocator,
  ) {}

  /**
   * Waits for the Get Started walkthrough, which the extension opens only after a 6 s wait for
   * VS Code to register it.
   */
  public async expectWalkthroughShown(): Promise<void> {
    await expect(this.page.getByText("Get Started with TestMyCode").first()).toBeVisible({
      timeout: 30_000,
    })
  }

  public async openMenu(): Promise<void> {
    // Scoped to the activity bar: editor tabs such as "TestMyCode Help" share the name.
    const activityBarTab = this.page
      .locator('[id="workbench\\.parts\\.activitybar"]')
      .getByRole("tab", { name: "TestMyCode" })
    const view = this.page.locator(SIDEBAR_WEBVIEW_SELECTOR)
    // A click on the entry of the container already shown hides the side bar, and after a
    // reload the extension shows the sidebar itself, so click only while it is not shown.
    await expect
      .poll(
        async () => {
          if (
            !(await isVisibleNow(view)) &&
            (await activityBarTab.getAttribute("aria-selected")) !== "true"
          ) {
            await activityBarTab.locator("a").click()
          }
          return isVisibleNow(view)
        },
        // On a cold start the view's document loads only once the extension has activated.
        { timeout: SIDEBAR_OPEN_TIMEOUT_MS, message: "the TestMyCode sidebar did not open" },
      )
      .toBe(true)
  }

  /**
   * The toast VS Code pops for a `Dialog` notification, matched on `text`.
   *
   * Scoped to the toast list because VS Code also mirrors each notification into an
   * off-screen `.monaco-alert` aria-live node, which would match twice.
   */
  public notificationToast(text: string | RegExp): Locator {
    return this.page.locator(".notifications-toasts").getByText(text)
  }

  /** A message the extension shows in the status bar for a few seconds, matched on `text`. */
  public statusBarMessage(text: string): Locator {
    return this.page.locator('[id="workbench\\.parts\\.statusbar"]').getByText(text)
  }

  /** Runs the command titled `title` ("Category: Name") from the command palette. */
  public async runPaletteCommand(title: string): Promise<void> {
    const palette = this.page.locator(".quick-input-widget")
    // A just-focused webview may swallow the key, and an editor opened meanwhile closes the
    // palette; a click that lands ran it.
    await expect(async () => {
      if (!(await palette.locator("input").isVisible())) {
        await this.page.keyboard.press("F1")
      }
      await palette.locator("input").fill(`>${title}`, { timeout: 2_000 })
      await palette
        .locator(".quick-input-list .monaco-list-row")
        .filter({ hasText: title })
        .first()
        .click({ timeout: 2_000 })
    }).toPass({ timeout: 30_000 })
    // A command that opens a quick pick reuses the palette's widget, often before it is seen hidden.
    await expect(async () => {
      const isPaletteShown =
        (await palette.isVisible()) && (await palette.locator("input").inputValue()).startsWith(">")
      expect(isPaletteShown).toBe(false)
    }).toPass()
  }

  /**
   * Runs `action`, which reloads the window, and returns once the reloaded window has loaded.
   * Until then the old window still answers queries, and a click landing there is lost.
   */
  public async reloadingWindow(action: () => Promise<void>): Promise<void> {
    const loaded = this.page.waitForEvent("load", { timeout: 30_000 })
    await action()
    await loaded
  }

  /**
   * Runs a command the palette lists only while the active editor is an exercise, such as
   * "TestMyCode: Reset Exercise". The palette checks that once on opening, so this first
   * waits for the Run Tests editor action, which needs the same key (package.json).
   */
  public async runExercisePaletteCommand(title: string): Promise<void> {
    await expect(
      this.page
        .getByRole("toolbar", { name: "Editor actions" })
        .getByLabel("Run Tests", { exact: true }),
    ).toBeVisible()
    await this.runPaletteCommand(title)
  }

  /** Submits the active editor's exercise from the palette; the editor title offers no Submit. */
  public async submitExercise(): Promise<void> {
    await this.runExercisePaletteCommand("TestMyCode: Submit")
  }

  public getSidePanel(): FrameLocator {
    return this.page
      .frameLocator(`${PANEL_WEBVIEW_SELECTOR} >> visible=true`)
      .last()
      .frameLocator("iframe#active-frame")
  }

  /** The webview whose screen is headed `heading`, whichever editor group it is in. */
  public async panelHeaded(heading: string): Promise<FrameLocator> {
    const webviews = this.page.locator(PANEL_WEBVIEW_SELECTOR)
    let found: FrameLocator | undefined
    await expect(async () => {
      for (let index = (await webviews.count()) - 1; index >= 0; index--) {
        const screen = webviews.nth(index).contentFrame().frameLocator("iframe#active-frame")
        if ((await screen.getByRole("heading", { level: 1, name: heading }).count()) > 0) {
          // By its own URL, not its position: a retained main panel keeps its frame in the
          // page, so frames before this one can come and go.
          const src = await webviews.nth(index).getAttribute("src")
          if (src === null) {
            continue
          }
          found = this.page
            .locator(`iframe.webview.ready[src=${JSON.stringify(src)}]`)
            .contentFrame()
            .frameLocator("iframe#active-frame")
          return
        }
      }
      throw new Error(`No webview is headed "${heading}"`)
    }).toPass({ timeout: 30_000 })
    if (!found) {
      throw new Error(`No webview is headed "${heading}"`)
    }
    return found
  }
}
