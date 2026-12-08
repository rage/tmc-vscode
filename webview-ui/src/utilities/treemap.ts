/** Where one item of a treemap goes, in the units of the area it was laid out in. */
export interface TreemapTile<T> {
  item: T
  x: number
  y: number
  width: number
  height: number
}

interface Rectangle {
  x: number
  y: number
  width: number
  height: number
}

/**
 * Lays `items` out over a `width` by `height` area, each tile's area proportional to its
 * `value`, as squarified treemaps do (Bruls, Huizing and van Wijk 2000): tiles stay close to
 * square, so their sizes compare at a glance. Items without a positive value get no tile.
 *
 * @returns The tiles, largest first.
 */
export function squarify<T>(
  items: readonly { value: number; item: T }[],
  width: number,
  height: number,
): TreemapTile<T>[] {
  const sorted = items.filter(({ value }) => value > 0).toSorted((a, b) => b.value - a.value)
  const total = sorted.reduce((sum, { value }) => sum + value, 0)
  if (total === 0 || width <= 0 || height <= 0) {
    return []
  }
  const scale = (width * height) / total
  const areas = sorted.map(({ value, item }) => ({ area: value * scale, item }))
  const tiles: TreemapTile<T>[] = []
  const free: Rectangle = { x: 0, y: 0, width, height }
  let row: typeof areas = []
  let rowSum = 0
  for (const next of areas) {
    const side = Math.min(free.width, free.height)
    // Sorted largest first, so a row's first tile is its largest and its last its smallest.
    const largest = row[0]?.area ?? next.area
    const smallest = row.at(-1)?.area ?? next.area
    if (
      row.length === 0 ||
      worstRatio(rowSum + next.area, largest, next.area, side) <=
        worstRatio(rowSum, largest, smallest, side)
    ) {
      row.push(next)
      rowSum += next.area
    } else {
      tiles.push(...placeRow(row, free))
      row = [next]
      rowSum = next.area
    }
  }
  tiles.push(...placeRow(row, free))
  return tiles
}

/**
 * The most elongated aspect ratio among a row's tiles of total area `sum`, laid along a side of
 * length `side`; only its largest and smallest tiles can be the worst.
 */
function worstRatio(sum: number, largest: number, smallest: number, side: number): number {
  const sideSquared = side * side
  return Math.max((sideSquared * largest) / (sum * sum), (sum * sum) / (sideSquared * smallest))
}

/** Lays `row` along the shorter side of `free` and takes the strip it fills out of `free`. */
function placeRow<T>(row: readonly { area: number; item: T }[], free: Rectangle): TreemapTile<T>[] {
  const sum = row.reduce((total, { area }) => total + area, 0)
  if (free.width >= free.height) {
    const stripWidth = sum / free.height
    let y = free.y
    const tiles = row.map(({ area, item }) => {
      const tile = { item, x: free.x, y, width: stripWidth, height: area / stripWidth }
      y += tile.height
      return tile
    })
    free.x += stripWidth
    free.width -= stripWidth
    return tiles
  }
  const stripHeight = sum / free.width
  let x = free.x
  const tiles = row.map(({ area, item }) => {
    const tile = { item, x, y: free.y, width: area / stripHeight, height: stripHeight }
    x += tile.width
    return tile
  })
  free.y += stripHeight
  free.height -= stripHeight
  return tiles
}

/** A tile of {@link nestedTreemap}: an item, at its depth below the laid out items. */
export interface NestedTreemapTile<T> extends TreemapTile<T> {
  depth: number
  /** The item's children have tiles of their own inside this one. */
  hasChildTiles: boolean
}

/** How {@link nestedTreemap} fits children inside their parent's tile. */
export interface NestingOptions<T> {
  /** Levels laid out, counting `items` as the first. */
  maxDepth: number
  /** Kept free at the top of a parent's tile, for its label. */
  headerHeight: number
  padding: number
  /** A parent whose inner area is narrower or lower than this keeps its children hidden. */
  minInnerSize: number
  /** Puts the items of a level whose tiles would be narrower or lower than `minSide` in one tile. */
  fold?: { minSide: number; group: (items: T[]) => T } | undefined
}

/**
 * Lays `items` out as {@link squarify} does, and each item's children inside its tile, down to
 * `options.maxDepth` levels or until a tile is too small to hold them. Two or more items too small
 * to tell apart become one `options.fold` group.
 *
 * @returns The tiles in pre-order, a parent before its children.
 */
export function nestedTreemap<T>(
  items: readonly T[],
  valueOf: (item: T) => number,
  childrenOf: (item: T) => readonly T[],
  width: number,
  height: number,
  options: NestingOptions<T>,
): NestedTreemapTile<T>[] {
  const folded = (level: readonly T[], area: Rectangle): readonly T[] => {
    const { fold } = options
    if (!fold) {
      return level
    }
    const small = new Set(
      squarify(
        level.map((item) => ({ value: valueOf(item), item })),
        area.width,
        area.height,
      )
        .filter((tile) => Math.min(tile.width, tile.height) < fold.minSide)
        .map((tile) => tile.item),
    )
    return small.size < 2
      ? level
      : [...level.filter((item) => !small.has(item)), fold.group([...small])]
  }
  const layOut = (level: readonly T[], area: Rectangle, depth: number): NestedTreemapTile<T>[] =>
    squarify(
      folded(level, area).map((item) => ({ value: valueOf(item), item })),
      area.width,
      area.height,
    ).flatMap((tile) => {
      const placed = { ...tile, x: tile.x + area.x, y: tile.y + area.y }
      const inner: Rectangle = {
        x: placed.x + options.padding,
        y: placed.y + options.headerHeight,
        width: placed.width - 2 * options.padding,
        height: placed.height - options.headerHeight - options.padding,
      }
      const children = childrenOf(tile.item)
      const canNest =
        depth + 1 < options.maxDepth &&
        children.length > 0 &&
        inner.width >= options.minInnerSize &&
        inner.height >= options.minInnerSize
      return [
        { ...placed, depth, hasChildTiles: canNest },
        ...(canNest ? layOut(children, inner, depth + 1) : []),
      ]
    })
  return layOut(items, { x: 0, y: 0, width, height }, 0)
}
