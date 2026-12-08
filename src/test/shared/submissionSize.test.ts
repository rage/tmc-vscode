import type { SubmissionSizeEntry } from "../../../shared/lib"
import {
  findSubmissionSizeEntry,
  formatBytes,
  largestFiles,
  sizeOfLimit,
} from "../../../shared/lib"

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

const tree: SubmissionSizeEntry = {
  name: "ex",
  path: "",
  isFolder: true,
  bytes: 1300,
  fileCount: 3,
  children: [
    {
      name: "src",
      path: "src",
      isFolder: true,
      bytes: 1200,
      fileCount: 2,
      children: [file("src/a.py", 1000), file("src/b.py", 200)],
    },
    file("c.py", 100),
  ],
}

suite("submission sizes", function () {
  test.each([
    [0, "0 kB"],
    [40, "0.1 kB"],
    [310, "0.3 kB"],
    [12_345, "12 kB"],
    [999_950, "1 MB"],
    [1_000_000, "1 MB"],
    [2_400_000, "2.4 MB"],
    [150_000_000, "150 MB"],
    [1_500_000_000, "1,500 MB"],
  ])("%i bytes read as %s", function (bytes, text) {
    expect(formatBytes(bytes)).toBe(text)
  })

  test("a size over its limit never reads as the limit", function () {
    expect(sizeOfLimit(1_000_001, 1_000_000)).toBe("1.1 MB of 1 MB")
    expect(sizeOfLimit(2_400_000, 1_000_000)).toBe("2.4 MB of 1 MB")
    expect(sizeOfLimit(999_999, 1_000_000)).toBe("1 MB of 1 MB")
  })

  test("an entry is found by its path, the exercise folder by the empty one", function () {
    expect(findSubmissionSizeEntry(tree, "")).toBe(tree)
    expect(findSubmissionSizeEntry(tree, "src/b.py")?.bytes).toBe(200)
    expect(findSubmissionSizeEntry(tree, "src/missing.py")).toBeUndefined()
    expect(findSubmissionSizeEntry(tree, "c.py/deeper")).toBeUndefined()
  })

  test("the largest files come from every folder, largest first", function () {
    expect(largestFiles(tree, 2).map(({ path }) => path)).toEqual(["src/a.py", "src/b.py"])
    expect(largestFiles(tree, 5).map(({ path }) => path)).toEqual(["src/a.py", "src/b.py", "c.py"])
  })
})
