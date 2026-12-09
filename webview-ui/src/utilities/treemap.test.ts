import { nestedTreemap, squarify } from "./treemap"

function area({ width, height }: { width: number; height: number }): number {
  return width * height
}

suite("squarify", () => {
  test("gives each item an area in proportion to its value, filling the whole map", () => {
    const tiles = squarify(
      [6, 6, 4, 3, 2, 2, 1].map((value) => ({ value, item: value })),
      600,
      400,
    )

    expect(tiles.map(({ item }) => item)).toEqual([6, 6, 4, 3, 2, 2, 1])
    for (const tile of tiles) {
      expect(area(tile)).toBeCloseTo((tile.item / 24) * 600 * 400, 6)
      expect(tile.x).toBeGreaterThanOrEqual(0)
      expect(tile.y).toBeGreaterThanOrEqual(0)
      expect(tile.x + tile.width).toBeLessThanOrEqual(600 + 1e-9)
      expect(tile.y + tile.height).toBeLessThanOrEqual(400 + 1e-9)
    }
  })

  test("keeps tiles close to square", () => {
    const tiles = squarify(
      Array.from({ length: 16 }, (_, index) => ({ value: 1, item: index })),
      400,
      400,
    )

    for (const { width, height } of tiles) {
      expect(Math.max(width / height, height / width)).toBeLessThan(2)
    }
  })

  test("leaves out items with nothing to show, and an area with no room", () => {
    expect(
      squarify(
        [
          { value: 0, item: "empty" },
          { value: 5, item: "full" },
        ],
        10,
        10,
      ),
    ).toEqual([{ item: "full", x: 0, y: 0, width: 10, height: 10 }])
    expect(squarify([{ value: 5, item: "full" }], 0, 10)).toEqual([])
  })
})

interface Entry {
  name: string
  size: number
  children: Entry[]
}

function entry(name: string, children: Entry[] = [], size = 0): Entry {
  return { name, children, size: size || children.reduce((sum, child) => sum + child.size, 0) }
}

function sizeOf(item: Entry): number {
  return item.size
}

function childrenOf(item: Entry): Entry[] {
  return item.children
}

suite("nestedTreemap", () => {
  const options = { maxDepth: 2, headerHeight: 20, padding: 4, minInnerSize: 24 }

  test("lays a parent's children inside its tile, below its label", () => {
    const folders = [entry("src", [entry("a", [], 3), entry("b", [], 1)]), entry("c", [], 4)]

    const tiles = nestedTreemap(folders, sizeOf, childrenOf, 400, 200, options)

    expect(tiles.map(({ item, depth }) => [item.name, depth])).toEqual([
      ["src", 0],
      ["a", 1],
      ["b", 1],
      ["c", 0],
    ])
    const parent = tiles[0]
    expect(parent?.hasChildTiles).toBe(true)
    for (const child of tiles.filter(({ depth }) => depth === 1)) {
      expect(child.x).toBeGreaterThanOrEqual((parent?.x ?? 0) + options.padding)
      expect(child.y).toBeGreaterThanOrEqual((parent?.y ?? 0) + options.headerHeight)
      expect(child.x + child.width).toBeLessThanOrEqual(
        (parent?.x ?? 0) + (parent?.width ?? 0) - options.padding + 1e-9,
      )
    }
  })

  test("folds two or more slivers of a level into one tile, but never a single one", () => {
    const fold = {
      minSide: 24,
      group: (items: Entry[]): Entry => entry(`${items.length} smaller`, [], items.length),
    }
    const level = [entry("big", [], 1000), entry("a", [], 1), entry("b", [], 1)]

    const folded = nestedTreemap(level, sizeOf, childrenOf, 400, 200, { ...options, fold })
    const single = nestedTreemap(level.slice(0, 2), sizeOf, childrenOf, 400, 200, {
      ...options,
      fold,
    })

    expect(folded.map(({ item }) => item.name)).toEqual(["big", "2 smaller"])
    expect(single.map(({ item }) => item.name)).toEqual(["big", "a"])
  })

  test("stops at the deepest level, and at tiles too small to hold children", () => {
    const nested = [entry("a", [entry("b", [entry("c", [], 1)])])]

    expect(
      nestedTreemap(nested, sizeOf, childrenOf, 400, 200, options).map(({ item }) => item.name),
    ).toEqual(["a", "b"])
    expect(
      nestedTreemap(nested, sizeOf, childrenOf, 30, 30, options).map(({ item, hasChildTiles }) => [
        item.name,
        hasChildTiles,
      ]),
    ).toEqual([["a", false]])
  })
})
