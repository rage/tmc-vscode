import { fireEvent, render, waitFor } from "@testing-library/svelte"
import { vi } from "vitest"

import { withinShadowRoot } from "../test/shadow"
import ToolbarButton from "./ToolbarButton.svelte"

suite("ToolbarButton component", () => {
  test("is a native button named and titled by its label", async () => {
    const { container } = render(ToolbarButton, {
      props: { icon: "close", label: "Close test results" },
    })
    const host = container.querySelector("vscode-toolbar-button")!
    const button = (await withinShadowRoot(host)).getByRole("button", {
      name: "Close test results",
    })
    expect(button.tagName).toBe("BUTTON")
    expect(host).toHaveAttribute("title", "Close test results")
    expect(host.icon).toBe("close")
  })

  test("fires onclick once when its inner button is clicked", async () => {
    const onclick = vi.fn()
    const { container } = render(ToolbarButton, { props: { icon: "copy", label: "Copy", onclick } })
    const host = container.querySelector("vscode-toolbar-button")!
    await fireEvent.click((await withinShadowRoot(host)).getByRole("button"))
    expect(onclick).toHaveBeenCalledOnce()
  })

  test("while pending, is named for the work, spins, ignores clicks and stays focusable", async () => {
    const onclick = vi.fn()
    const { container } = render(ToolbarButton, {
      props: {
        icon: "refresh",
        label: "Refresh",
        pending: true,
        pendingLabel: "Refreshing…",
        onclick,
      },
    })
    const host = container.querySelector("vscode-toolbar-button")!
    const button = (await withinShadowRoot(host)).getByRole("button", { name: "Refreshing…" })
    expect(host).toHaveAttribute("aria-busy", "true")
    expect(host.icon).toBe("loading")
    expect(button).not.toHaveAttribute("disabled")
    await waitFor(() => expect(shadowIcon(host).spin).toBe(true))

    await fireEvent.click(button)
    expect(onclick).not.toHaveBeenCalled()
  })

  test("stops spinning its icon once no longer pending", async () => {
    const { container, rerender } = render(ToolbarButton, {
      props: { icon: "refresh", label: "Refresh", pending: true },
    })
    const host = container.querySelector("vscode-toolbar-button")!
    await waitFor(() => expect(shadowIcon(host).spin).toBe(true))
    await rerender({ icon: "refresh", label: "Refresh", pending: false })
    await waitFor(() => expect(shadowIcon(host).spin).toBe(false))
    expect(host.icon).toBe("refresh")
  })
})

function shadowIcon(host: Element): Element & { spin: boolean } {
  return host.shadowRoot!.querySelector("vscode-icon") as Element & { spin: boolean }
}
