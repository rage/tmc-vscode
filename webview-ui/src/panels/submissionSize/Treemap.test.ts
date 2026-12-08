import { fireEvent, render, screen, within } from "@testing-library/svelte"

import type { SubmissionSizeEntry } from "../../../../shared/lib"
import Treemap from "./Treemap.svelte"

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

const DATA: SubmissionSizeEntry = {
  name: "data",
  path: "data",
  isFolder: true,
  bytes: 2_300_000,
  fileCount: 2,
  children: [file("data/big.csv", 2_000_000), file("data/small.csv", 300_000)],
}
const ROOT: SubmissionSizeEntry = {
  name: "hello",
  path: "",
  isFolder: true,
  bytes: 2_400_000,
  fileCount: 3,
  children: [DATA, file("main.py", 100_000)],
}

function renderMap() {
  const onopenfolder = vi.fn()
  const onselectfile = vi.fn()
  render(Treemap, {
    props: {
      folder: ROOT,
      totalBytes: ROOT.bytes,
      selectedPath: "data/small.csv",
      onopenfolder,
      onselectfile,
    },
  })
  const tiles = within(screen.getByRole("group", { name: "Map of hello" })).getAllByRole("button")
  return { tiles, onopenfolder, onselectfile }
}

suite("Treemap", () => {
  beforeEach(() => {
    // jsdom lays out nothing, and the map draws no tiles in no room.
    Object.defineProperty(HTMLElement.prototype, "clientWidth", {
      configurable: true,
      get: () => 600,
    })
  })
  afterEach(() => {
    Reflect.deleteProperty(HTMLElement.prototype, "clientWidth")
  })

  test("names each tile with its size and share, a folder before its contents", () => {
    const { tiles } = renderMap()

    expect(
      tiles.map((tile) => tile.textContent.replaceAll(/\s+/g, " ").replaceAll(" ,", ",").trim()),
    ).toEqual([
      "data 2.3 MB, folder, 96%",
      "big.csv 2 MB, file, 83%",
      "small.csv 300 kB, file, 13%",
      "main.py 100 kB, file, 4%",
    ])
    expect(tiles.map((tile) => tile.getAttribute("aria-pressed"))).toEqual([
      null,
      "false",
      "true",
      "false",
    ])
  })

  test("is one tab stop whose arrow keys move between tiles", async () => {
    const { tiles } = renderMap()
    expect(tiles.map((tile) => tile.tabIndex)).toEqual([0, -1, -1, -1])

    tiles[0]?.focus()
    await fireEvent.keyDown(tiles[0] as HTMLElement, { key: "ArrowRight" })
    expect(document.activeElement).toBe(tiles[1])
    await fireEvent.keyDown(tiles[1] as HTMLElement, { key: "End" })
    expect(document.activeElement).toBe(tiles[3])
    await fireEvent.keyDown(tiles[3] as HTMLElement, { key: "ArrowDown" })
    expect(document.activeElement).toBe(tiles[3])
    await fireEvent.keyDown(tiles[3] as HTMLElement, { key: "Home" })
    expect(document.activeElement).toBe(tiles[0])
    expect(tiles.map((tile) => tile.tabIndex)).toEqual([0, -1, -1, -1])
  })

  test("a folder's tile opens the folder, a file's selects the file", async () => {
    const { tiles, onopenfolder, onselectfile } = renderMap()

    await fireEvent.click(tiles[0] as HTMLElement)
    await fireEvent.click(tiles[3] as HTMLElement)

    expect(onopenfolder).toHaveBeenCalledExactlyOnceWith(DATA)
    expect(onselectfile).toHaveBeenCalledExactlyOnceWith(ROOT.children[1])
  })
})
