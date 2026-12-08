import { render, screen } from "@testing-library/svelte"

import SegmentedMeter from "./SegmentedMeter.svelte"

const SEGMENTS = [
  { awarded: 14, available: 34, isLocked: false },
  { awarded: 0, available: 0, isLocked: false },
  { awarded: 0, available: 27, isLocked: true },
]

suite("SegmentedMeter component", () => {
  test("is one meter read out as the whole score", () => {
    render(SegmentedMeter, {
      props: { label: "Course points", awarded: 14, available: 61, segments: SEGMENTS },
    })
    const meter = screen.getByRole("meter", { name: "Course points" })
    expect(meter).toHaveAttribute("aria-valuenow", "14")
    expect(meter).toHaveAttribute("aria-valuemax", "61")
    expect(meter).toHaveAttribute("aria-valuetext", "14 of 61 points")
    expect(screen.getByText("14 of 61 points")).toBeInTheDocument()
  })

  test("draws a segment per part with points, as wide as its share, filled by what was earned", () => {
    const { container } = render(SegmentedMeter, {
      props: { label: "Course points", awarded: 14, available: 61, segments: SEGMENTS },
    })
    const segments = [...container.querySelectorAll<HTMLElement>(".segment")]
    expect(segments.map((segment) => segment.style.flexGrow)).toEqual(["34", "27"])
    expect(segments[0]?.style.getPropertyValue("--segment-fraction")).toBe(String(14 / 34))
    expect(segments[1]).toHaveClass("is-locked")
  })
})
