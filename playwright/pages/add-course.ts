import type { FrameLocator, Locator, Page } from "@playwright/test"

import { expectVisibleInWebview } from "./tmc"

/**
 * The add-course screen in the main panel, driven by its accessible names
 * (webview-ui/src/panels/AddCourse.svelte).
 */
export class AddCoursePage {
  public constructor(
    public readonly page: Page,
    public readonly webview: FrameLocator,
  ) {}

  public async expectShown(): Promise<void> {
    await expectVisibleInWebview(
      this.webview.getByRole("heading", { level: 1, name: "Add Course" }),
    )
  }

  /** A backend's part of the screen: the student's MOOC.fi courses, or the TMC ones. */
  public section(site: "courses.mooc.fi" | "tmc.mooc.fi"): Locator {
    const name = site === "courses.mooc.fi" ? "Your Courses" : "More Courses"
    return this.webview.getByRole("region", { name })
  }

  /** Opens the tmc.mooc.fi section, which starts collapsed beside courses.mooc.fi. */
  public async expandTmc(): Promise<void> {
    const toggle = this.section("tmc.mooc.fi").getByRole("button", {
      name: "More Courses",
      exact: true,
    })
    if ((await toggle.getAttribute("aria-expanded")) !== "true") {
      await toggle.click()
    }
  }

  /** The card of the course or organization named `name`. */
  public card(name: string): Locator {
    return this.webview
      .getByRole("listitem")
      .filter({ has: this.webview.getByRole("heading", { level: 3, name, exact: true }) })
  }

  public async search(text: string): Promise<void> {
    await this.webview
      .getByRole("searchbox", { name: "Search courses and organizations" })
      .fill(text)
  }

  /** Adds a courses.mooc.fi course the student is enrolled in. */
  public async addMoocCourse(name: string): Promise<void> {
    await this.section("courses.mooc.fi")
      .getByRole("button", { name: `Add ${name}` })
      .click()
  }

  /** Adds a tmc.mooc.fi course, which is listed under its organization. */
  public async addTmcCourse(organization: string, name: string): Promise<void> {
    await this.expandTmc()
    const tmc = this.section("tmc.mooc.fi")
    await tmc.getByRole("button", { name: `Show courses of ${organization}` }).click()
    await tmc.getByRole("button", { name: `Add ${name}` }).click()
  }
}
