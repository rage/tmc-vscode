import { fireEvent, render, screen, within } from "@testing-library/svelte"

import type {
  SubmissionSizeEntry,
  SubmissionSizePanel,
  SubmissionSizeReport,
} from "../../../shared/lib"
import { makeTmcKind } from "../../../shared/lib"
import { postedMessages, replyToRequest } from "../test/setup"
import SubmissionSize from "./SubmissionSize.svelte"

function file(path: string, bytes: number): SubmissionSizeEntry {
  return {
    name: path.split("/").at(-1) ?? path,
    path,
    isFolder: false,
    bytes,
    fileCount: 1,
    children: [],
  }
}

function folder(path: string, children: SubmissionSizeEntry[]): SubmissionSizeEntry {
  return {
    name: path.split("/").at(-1) ?? path,
    path,
    isFolder: true,
    bytes: children.reduce((sum, child) => sum + child.bytes, 0),
    fileCount: children.reduce((sum, child) => sum + child.fileCount, 0),
    children,
  }
}

function report(root: SubmissionSizeEntry): SubmissionSizeReport {
  return {
    totalBytes: root.bytes,
    limitBytes: 1_000_000,
    isOverLimit: root.bytes > 1_000_000,
    isLimitFromCourse: false,
    root,
  }
}

const OVER = report({
  ...folder("", [
    folder("data", [file("data/big.csv", 2_000_000), file("data/small.csv", 300_000)]),
    file("main.py", 100_000),
  ]),
  name: "hello",
})

function sizePanel(isSubmitBlocked = false): SubmissionSizePanel {
  return {
    id: 8,
    type: "SubmissionSize",
    exerciseId: makeTmcKind({ tmcExerciseId: 1 }),
    exerciseName: "hello",
    isSubmitBlocked,
  }
}

async function measured(value: SubmissionSizeReport, isSubmitBlocked = false): Promise<void> {
  render(SubmissionSize, { props: { panel: sizePanel(isSubmitBlocked) } })
  replyToRequest("requestSubmissionSize", { ok: true, value })
  await screen.findByRole("heading", { level: 2, name: /size limit|too large/i })
}

function contents(): string[][] {
  const table = screen.getByRole("table")
  return within(table)
    .getAllByRole("row")
    .slice(1)
    .map((row) =>
      [...row.querySelectorAll("th, td")]
        .slice(0, 3)
        .map((cell) => cell.textContent.replaceAll(/\s+/g, " ").trim()),
    )
}

function measuredCount(): number {
  return postedMessages.mock.calls.filter(
    ([message]) => (message as { type: string }).type === "requestSubmissionSize",
  ).length
}

suite("SubmissionSize panel", () => {
  test("measures the exercise it shows, and says so meanwhile", () => {
    render(SubmissionSize, { props: { panel: sizePanel() } })

    expect(screen.getByText("Measuring the submission…")).toBeInTheDocument()
    expect(postedMessages).toHaveBeenCalledWith({
      type: "requestSubmissionSize",
      requestId: expect.any(Number),
      sourcePanel: { id: 8, type: "SubmissionSize" },
    })
  })

  test("a stopped submit over the limit says so, with the size against the limit", async () => {
    await measured(OVER, true)

    expect(screen.getByRole("heading", { name: "Not submitted: too large" })).toBeInTheDocument()
    expect(screen.getByRole("meter", { name: "Submission size" })).toHaveAttribute(
      "aria-valuetext",
      "2.4 MB of 1 MB",
    )
    expect(screen.queryByText("Submit")).toBeNull()
  })

  test("maps the files only when there is more than one to compare", async () => {
    await measured(report({ ...folder("", [file("main.py", 3400)]), name: "hello" }))
    expect(screen.queryByRole("group", { name: /^Map of/ })).toBeNull()
    expect(contents()).toEqual([["main.py", "3.4 kB", "100%"]])
  })

  test("under the limit after a stopped submit, offers to submit", async () => {
    await measured(report({ ...folder("", [file("main.py", 3400)]), name: "hello" }), true)

    expect(screen.getByRole("heading", { name: "Within the size limit" })).toBeInTheDocument()
    expect(screen.getByRole("meter", { name: "Submission size" })).toHaveAttribute(
      "aria-valuetext",
      "3.4 kB of 1 MB",
    )
    await fireEvent.click(screen.getByText("Submit"))
    expect(postedMessages).toHaveBeenLastCalledWith({
      type: "runCommand",
      command: "tmc.submitExercise",
    })
  })

  test("lists a folder's contents with their sizes and shares, and opens a folder", async () => {
    await measured(OVER)

    expect(contents()).toEqual([
      ["data 2 files", "2.3 MB", "96%"],
      ["main.py", "100 kB", "4%"],
    ])
    await fireEvent.click(screen.getByRole("button", { name: "Open folder data" }))

    expect(contents()).toEqual([
      ["big.csv", "2 MB", "83%"],
      ["small.csv", "300 kB", "13%"],
    ])
    const breadcrumbs = screen.getByRole("navigation", { name: "Folder" })
    expect(within(breadcrumbs).getByText("data")).toHaveAttribute("aria-current", "location")
    await fireEvent.click(within(breadcrumbs).getByRole("button", { name: "hello" }))
    expect(contents()[0]?.[0]).toBe("data 2 files")
  })

  test("lists the largest files of every folder", async () => {
    await measured(OVER)

    const largest = screen.getByRole("region", { name: "Largest files" })
    expect(
      within(largest)
        .getAllByRole("listitem")
        .map((item) => item.textContent.replaceAll(/\s+/g, " ").replace("Delete…", "").trim()),
    ).toEqual(["data/big.csv 2 MB", "data/small.csv 300 kB", "main.py 100 kB"])
  })

  test("asks the host to delete an entry, and measures again once it is gone", async () => {
    await measured(OVER)

    await fireEvent.click(
      within(screen.getByRole("table")).getByRole("button", { name: "Delete main.py" }),
    )
    expect(postedMessages).toHaveBeenLastCalledWith({
      type: "deleteSubmittedPath",
      requestId: expect.any(Number),
      sourcePanel: { id: 8, type: "SubmissionSize" },
      path: "main.py",
    })
    const measuredBefore = measuredCount()
    replyToRequest("deleteSubmittedPath", { ok: true, value: "deleted" })
    await vi.waitFor(() => expect(measuredCount()).toBe(measuredBefore + 1))
  })

  test("a cancelled delete measures nothing again, and a failed one says why", async () => {
    await measured(OVER)
    await fireEvent.click(
      within(screen.getByRole("table")).getByRole("button", { name: "Delete main.py" }),
    )
    replyToRequest("deleteSubmittedPath", { ok: true, value: "cancelled" })
    await fireEvent.click(
      within(screen.getByRole("table")).getByRole("button", { name: "Delete data" }),
    )
    replyToRequest("deleteSubmittedPath", {
      ok: false,
      error: { message: "data is no longer among the files submitted." },
    })

    expect(await screen.findByText("The file could not be deleted")).toBeInTheDocument()
    expect(measuredCount()).toBe(1)
  })

  test("a failed measurement says why and can be tried again", async () => {
    render(SubmissionSize, { props: { panel: sizePanel() } })
    replyToRequest("requestSubmissionSize", { ok: false, error: { message: "spawn failed" } })

    expect(await screen.findByText("The submission could not be measured")).toBeInTheDocument()
    await fireEvent.click(screen.getByText("Try Again"))
    replyToRequest("requestSubmissionSize", { ok: true, value: OVER })
    expect(await screen.findByRole("heading", { name: "Too large to submit" })).toBeInTheDocument()
  })
})
