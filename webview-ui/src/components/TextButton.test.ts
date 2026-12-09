import { fireEvent, render, screen } from "@testing-library/svelte"
import { createRawSnippet } from "svelte"
import { vi } from "vitest"

import TextButton from "./TextButton.svelte"

function text(label: string) {
  return createRawSnippet(() => ({ render: () => `<span>${label}</span>` }))
}

suite("TextButton component", () => {
  test("is a button named by its text", async () => {
    const onclick = vi.fn()
    render(TextButton, { props: { children: text("Show Results"), onclick } })
    await fireEvent.click(screen.getByRole("button", { name: "Show Results" }))
    expect(onclick).toHaveBeenCalledOnce()
  })

  test("while pending, says it is working and ignores clicks", async () => {
    const onclick = vi.fn()
    render(TextButton, { props: { children: text("Log Out"), onclick, pending: true } })
    const button = screen.getByRole("button", { name: /^Log Out ?\(working\)$/ })
    expect(button).toHaveAttribute("aria-busy", "true")
    await fireEvent.click(button)
    expect(onclick).not.toHaveBeenCalled()
  })
})
