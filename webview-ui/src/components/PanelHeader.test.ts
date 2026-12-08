import { render, screen } from "@testing-library/svelte"
import { createRawSnippet } from "svelte"
import { vi } from "vitest"

import PanelHeader from "./PanelHeader.svelte"

suite("PanelHeader component", () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  test("focuses its heading on mount so navigation does not drop focus to the body", () => {
    vi.spyOn(document, "hasFocus").mockReturnValue(true)
    render(PanelHeader, { props: { title: "My Courses" } })
    const heading = screen.getByRole("heading", { level: 1, name: "My Courses" })
    expect(heading).toHaveAttribute("tabindex", "-1")
    expect(heading).toHaveFocus()
  })

  test("leaves focus alone when asked", () => {
    vi.spyOn(document, "hasFocus").mockReturnValue(true)
    render(PanelHeader, { props: { title: "Tests: part01-01", shouldFocusOnMount: false } })
    expect(screen.getByRole("heading", { level: 1 })).not.toHaveFocus()
  })

  test("shows the subtitle outside the heading", () => {
    render(PanelHeader, {
      props: { title: "Sum of numbers", subtitle: "Python Programming" },
    })
    expect(screen.getByRole("heading", { level: 1 })).toHaveAccessibleName("Sum of numbers")
    expect(screen.getByText("Python Programming")).toBeInTheDocument()
  })

  test("puts each line of a subtitle on its own line", () => {
    render(PanelHeader, {
      props: {
        title: "Sum of numbers",
        subtitle: ["Python Programming", "University of Helsinki"],
      },
    })
    expect(screen.getByText("Python Programming")).toBeInTheDocument()
    expect(screen.getByText("University of Helsinki")).toBeInTheDocument()
  })

  test("renders its toolbar", () => {
    render(PanelHeader, {
      props: {
        title: "Python Course",
        toolbar: createRawSnippet(() => ({ render: () => "<button>Refresh</button>" })),
      },
    })
    expect(screen.getByRole("button", { name: "Refresh" })).toBeInTheDocument()
  })
})
