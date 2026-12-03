import { render, screen } from "@testing-library/svelte"
import { vi } from "vitest"

import Spinner from "./Spinner.svelte"

suite("Spinner component", () => {
  test("hides the ring beside a visible label instead of raising an alert", async () => {
    const { container } = render(Spinner, { props: { label: "Loading courses" } })
    const ring = container.querySelector("vscode-progress-ring")!
    await ring.updateComplete
    expect(screen.getByText("Loading courses")).toBeVisible()
    expect(ring).toHaveAttribute("role", "presentation")
    expect(ring).toHaveAttribute("aria-hidden", "true")
    expect(screen.queryByRole("alert")).not.toBeInTheDocument()
  })

  test("announces its label when it appears, unless told something else says it", async () => {
    vi.useFakeTimers()
    try {
      render(Spinner, { props: { label: "Restoring…" } })
      await vi.advanceTimersByTimeAsync(1000)
      expect(screen.getByTestId("announcer")).toHaveTextContent("Restoring…")

      render(Spinner, { props: { label: "Loading submissions…", isAnnounced: false } })
      await vi.advanceTimersByTimeAsync(1000)
      expect(screen.getByTestId("announcer")).toHaveTextContent("Restoring…")
    } finally {
      vi.useRealTimers()
    }
  })
})
