import { expect } from "@playwright/test"
import type { FrameLocator, Locator } from "@playwright/test"

import { AddCoursePage } from "./add-course"
import { expectVisibleInWebview, SIDEBAR_WEBVIEW_SELECTOR, TmcPage } from "./tmc"

function escaped(text: string): string {
  return text.replaceAll(/[.*+?^${}()|[\]\\]/g, "\\$&")
}

/** A name that is `text` alone or `text` followed by a comma and more. */
function namedFor(text: string): RegExp {
  return new RegExp(`^${escaped(text)}(,|$)`)
}

/**
 * A part row's name: the part's name, led by its chapter number ("1. Loops") when it has one,
 * then its deadline and points, or ", locked".
 */
function partNamed(text: string): RegExp {
  return new RegExp(`^(\\d+\\. )?${escaped(text)}([ ,]|$)`)
}

/** The first-run screen's login button, "Log In with Your MOOC.fi Account". */
export const FIRST_RUN_LOG_IN = /^Log In with Your MOOC\.fi Account$/

/**
 * The TestMyCode sidebar (`tmc.sidebar`, webview-ui/src/panels/Sidebar.svelte), driven by
 * accessible names. An exercise row is named "<exercise>, <status>" with `accessibleStatus`
 * (shared/sidebar.ts), e.g. "not started", "passed" or "out of tries"; a part row is named by
 * its name, deadline and points, e.g. "Osa 4 due in 6 days 2 of 38 points", or ", locked".
 */
export class SidebarPage extends TmcPage {
  public async goto(): Promise<void> {
    await this.openMenu()
  }

  /** The sidebar's document. A webview view's frame sits in VS Code's overlay, not in its pane. */
  public frame(): FrameLocator {
    return this.page
      .locator(SIDEBAR_WEBVIEW_SELECTOR)
      .contentFrame()
      .frameLocator("iframe#active-frame")
  }

  /** The pinned block at the top: the current exercise, or "Continue with". */
  public block(): Locator {
    return this.frame().getByRole("region", { name: "Current exercise" })
  }

  /** One of the block's buttons and text actions, e.g. "Run Tests" or "Show Results". */
  public blockButton(name: BlockButton): Locator {
    return this.block().getByRole("button", { name, exact: true })
  }

  /** Waits for the block to name exercise `name`. */
  public async expectCurrentExercise(name: string): Promise<void> {
    await expectVisibleInWebview(this.block().getByRole("heading", { name, exact: true }))
  }

  /** Runs `item` from the block's More menu, e.g. "Submission History" or "Reset Exercise…". */
  public async runMoreAction(item: MoreMenuItem): Promise<void> {
    await this.blockButton("More Actions").click()
    await this.frame().getByRole("menuitem", { name: item, exact: true }).click()
  }

  /** The course dropdown, which names the course the sidebar shows. */
  public courseDropdown(): Locator {
    return this.frame().locator('button[aria-haspopup="listbox"]')
  }

  /** Waits for the sidebar to show the course titled `title`. */
  public async expectCourse(title: string): Promise<void> {
    await expectVisibleInWebview(this.courseDropdown())
    await expect(this.courseDropdown()).toHaveAccessibleName(namedFor(title), { timeout: 30_000 })
  }

  /** Opens the course list, which the dropdown keeps in the list zone until closed. */
  public async openCourseList(): Promise<Locator> {
    const dropdown = this.courseDropdown()
    if ((await dropdown.getAttribute("aria-expanded")) !== "true") {
      await dropdown.click()
    }
    const list = this.frame().getByRole("listbox", { name: "Courses" })
    await expect(list).toBeVisible()
    return list
  }

  /** Shows the course titled `title`, from the course list. */
  public async selectCourse(title: string): Promise<void> {
    const list = await this.openCourseList()
    await list.getByRole("option", { name: namedFor(title) }).click()
    await this.expectCourse(title)
  }

  /** Runs `item` from the shown course's menu beside the dropdown, e.g. "Remove Course…". */
  public async runCourseMenuAction(item: CourseMenuItem): Promise<void> {
    await this.frame().getByRole("button", { name: "Course Actions", exact: true }).click()
    await this.frame().getByRole("menuitem", { name: item, exact: true }).click()
  }

  /** The tree of the shown course's parts and exercises. */
  public tree(): Locator {
    return this.frame().getByRole("tree", { name: "Exercises" })
  }

  /** The row of the part or exercise named `name`. */
  public row(name: string): Locator {
    return this.tree().getByRole("treeitem", { name: namedFor(name) })
  }

  /** The row of the part named `name`. */
  public partRow(name: string): Locator {
    return this.tree().getByRole("treeitem", { name: partNamed(name) })
  }

  /** Expands the part named `name` unless it already is. */
  public async expandPart(name: string): Promise<void> {
    const part = this.partRow(name)
    await expect(part).toHaveAttribute("aria-expanded", /true|false/)
    if ((await part.getAttribute("aria-expanded")) === "false") {
      await part.click()
    }
    await expect(part).toHaveAttribute("aria-expanded", "true")
  }

  /** Waits for the exercise row `name` to say `status`, e.g. "passed" or "out of tries". */
  public async expectRowStatus(name: string, status: string | RegExp): Promise<void> {
    const pattern =
      typeof status === "string"
        ? new RegExp(`^${escaped(name)},.*${escaped(status)}`, "i")
        : new RegExp(`^${escaped(name)},.*${status.source}`, status.flags)
    await expect(this.row(name)).toHaveAccessibleName(pattern, { timeout: 30_000 })
  }

  /**
   * Opens the exercise `name` from its row. Outside the course workspace that opens the
   * workspace, which reloads the window; returns once the exercise's file is shown either way.
   */
  public async openExercise(name: string): Promise<void> {
    const isInWorkspace = await this.isInCourseWorkspace()
    if (isInWorkspace) {
      await this.row(name).click()
    } else {
      await this.reloadingWindow(() => this.row(name).click())
      await expect(this.page).toHaveTitle(/\(Workspace\)/, { timeout: 30_000 })
    }
    await this.expectCurrentExercise(name)
  }

  /** Opens the shown course's workspace from the Continue block, which reloads the window. */
  public async openCourseWorkspace(): Promise<void> {
    const open = this.blockButton("Open Course Workspace")
    // A busy button ignores clicks.
    await expect(open).not.toHaveAttribute("aria-busy", "true", { timeout: 30_000 })
    await this.reloadingWindow(() => open.click())
    await expect(this.page).toHaveTitle(/\(Workspace\)/, { timeout: 30_000 })
  }

  private async isInCourseWorkspace(): Promise<boolean> {
    return /\(Workspace\)/.test(await this.page.title())
  }

  /** The notice lines at the top of the list, most urgent first. */
  public notices(): Locator {
    return this.frame().getByRole("list", { name: "Notices" }).getByRole("listitem")
  }

  /** The notice whose text matches `text`. */
  public notice(text: string | RegExp): Locator {
    return this.notices().filter({ hasText: text })
  }

  /** Clicks the button `name` on the notice matching `text`, e.g. "Show" or "Trust Workspace". */
  public async runNoticeAction(text: string | RegExp, name: NoticeButton): Promise<void> {
    await this.notice(text).getByRole("button", { name, exact: true }).click()
  }

  /**
   * Fetches the courses afresh, as the view title's Refresh button does, and waits for the
   * refresh to end: a second click while one runs joins it rather than fetching again.
   */
  public async refresh(): Promise<void> {
    const progress = this.page.locator(
      '[id="workbench\\.parts\\.sidebar"] .monaco-progress-container.active',
    )
    await this.page.getByRole("button", { name: "Refresh Courses", exact: true }).click()
    // A quick refresh can end before its progress bar is ever seen.
    await progress.waitFor({ state: "visible", timeout: 2_000 }).catch(() => {})
    await expect(progress).toHaveCount(0, { timeout: 30_000 })
  }

  /** Opens the add-course screen from the "+" in the view's title bar, shown once activated. */
  public async openAddCourse(): Promise<AddCoursePage> {
    const add = this.page
      .getByRole("toolbar", { name: "TestMyCode actions" })
      .getByRole("button", { name: "Add Course", exact: true })
    await expect(add).toBeVisible({ timeout: 30_000 })
    await add.click()
    // By heading: a panel revealed again keeps its place, behind webviews opened since.
    return new AddCoursePage(this.page, await this.panelHeaded("Add Course"))
  }

  /** Adds a tmc.mooc.fi course and waits for the sidebar to show it. */
  public async addNewCourse(name: string): Promise<void> {
    const addCourse = await this.openAddCourse()
    await addCourse.addTmcCourse("Test Organization", name)
    await this.expectCourse(name)
  }

  /**
   * Adds a courses.mooc.fi course and waits for the sidebar to show it. Logs in first: enrolled
   * courses are listed only with a session.
   */
  public async addNewMoocCourse(name: string): Promise<void> {
    const addCourse = await this.logInToMooc()
    await addCourse.addMoocCourse(name)
    await this.expectCourse(name)
  }

  /** Logs in from the add-course screen, which offers it while courses.mooc.fi has no session. */
  public async startMoocLogin(): Promise<AddCoursePage> {
    const addCourse = await this.openAddCourse()
    await addCourse.webview.getByRole("button", { name: "Log In", exact: true }).click()
    return addCourse
  }

  /**
   * Runs the device flow to completion against the mock's auto-approving client, which leaves
   * the add-course screen showing the enrolled courses.
   */
  public async logInToMooc(): Promise<AddCoursePage> {
    const addCourse = await this.startMoocLogin()
    await expect(this.statusBarMessage("Logged in.")).toBeVisible()
    await addCourse.expectShown()
    return addCourse
  }

  /** The first-run screen's Log In, shown while logged out with no course. */
  public firstRunLogIn(): Locator {
    return this.frame().getByRole("button", { name: FIRST_RUN_LOG_IN })
  }

  /** Opens the shown course's menu without choosing an item. */
  public async openCourseMenu(): Promise<Locator> {
    await this.frame().getByRole("button", { name: "Course Actions", exact: true }).click()
    return this.frame().getByRole("menu")
  }

  /** Opens the block's More menu without choosing an item. */
  public async openMoreMenu(): Promise<Locator> {
    await this.blockButton("More Actions").click()
    return this.frame().getByRole("menu")
  }

  /** Logs out from the account line at the bottom of the course list. */
  public async logOut(): Promise<void> {
    await this.openCourseList()
    await this.frame().getByRole("button", { name: "Log Out", exact: true }).click()
  }
}

/** The block's buttons and text actions, by accessible name. */
export type BlockButton =
  | "Run Program"
  | "Run Tests"
  | "Exercise Page"
  | "Log In to Submit"
  | "Next Exercise"
  | "Course Home"
  | "Get Help"
  | "Model Solution"
  | "More Actions"
  | "Open Course Workspace"
  | "Open Exercise"

/** The block's More menu items, by accessible name. */
export type MoreMenuItem =
  | "Show Results"
  | "Submission History"
  | "Submission Size"
  | "Download"
  | "Submit"
  | "Reset Exercise…"

/** The course menu's items, by accessible name; `course.actions` in shared/sidebar.ts. */
export type CourseMenuItem =
  | "Open Course Material"
  | "Download All Exercises"
  | "Close Completed Exercises"
  | "Find Course Online"
  | "Remove Course…"

/** The buttons a notice line offers, by accessible name. */
export type NoticeButton =
  | "Show"
  | "Download"
  | "Dismiss"
  | "Log In"
  | "Try Again"
  | "Trust Workspace"
  | "Enroll Again"
  | "Remove Course"
  | "Update"
  | "Install"
  | "Add Next Run"
