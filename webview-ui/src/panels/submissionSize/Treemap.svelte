<script lang="ts">
  import type { SubmissionSizeEntry } from "../../../../shared/lib"
  import { formatBytes } from "../../../../shared/lib"
  import type { NestedTreemapTile } from "../../utilities/treemap"
  import { nestedTreemap } from "../../utilities/treemap"
  import { shareText } from "./share"

  interface Props {
    /** The folder whose contents fill the map. */
    folder: SubmissionSizeEntry
    /** What shares are of: the whole submission. */
    totalBytes: number
    /** The file whose tile shows as selected. */
    selectedPath: string | undefined
    onopenfolder: (folder: SubmissionSizeEntry) => void
    onselectfile: (file: SubmissionSizeEntry) => void
  }

  /**
   * A folder's submitted contents as tiles sized by their bytes, with each subfolder's contents
   * inside its tile while they fit. One tab stop: the arrow keys move between tiles, a folder
   * before its contents, and Enter opens a folder or selects a file.
   */
  let { folder, totalBytes, selectedPath, onopenfolder, onselectfile }: Props = $props()

  /** An entry's tile, or one tile for the entries of a folder too small to tell apart. */
  type MapItem =
    | { kind: "entry"; entry: SubmissionSizeEntry }
    | { kind: "smaller"; key: string; bytes: number; fileCount: number }

  // Below this a tile's text is hidden, though screen readers still read it.
  const LABEL_MIN_WIDTH_PX = 56
  const LABEL_MIN_HEIGHT_PX = 36
  const TILE_GAP_PX = 2
  const NESTING = {
    maxDepth: 3,
    headerHeight: 22,
    padding: 4,
    minInnerSize: 24,
    fold: {
      minSide: 24,
      group: (items: MapItem[]): MapItem => ({
        kind: "smaller",
        key: items.map((item) => keyOf(item)).join("\n"),
        bytes: items.reduce((sum, item) => sum + bytesOf(item), 0),
        fileCount: items.reduce(
          (sum, item) => sum + (item.kind === "entry" ? item.entry.fileCount : item.fileCount),
          0,
        ),
      }),
    },
  }

  function keyOf(item: MapItem): string {
    return item.kind === "entry" ? item.entry.path : item.key
  }

  function bytesOf(item: MapItem): number {
    return item.kind === "entry" ? item.entry.bytes : item.bytes
  }

  let width = $state(0)
  const height = $derived(Math.round(Math.min(320, Math.max(160, width * 0.5))))
  const tiles = $derived(
    nestedTreemap<MapItem>(
      folder.children.map((entry) => ({ kind: "entry", entry })),
      bytesOf,
      (item) =>
        item.kind === "entry" ? item.entry.children.map((entry) => ({ kind: "entry", entry })) : [],
      width,
      height,
      NESTING,
    ),
  )
  const entryTiles = $derived(
    tiles.flatMap((tile) =>
      tile.item.kind === "entry" ? [{ ...tile, entry: tile.item.entry }] : [],
    ),
  )
  const smallerTiles = $derived(
    tiles.flatMap((tile) =>
      tile.item.kind === "smaller" ? [{ ...tile, smaller: tile.item }] : [],
    ),
  )
  let focusedIndex = $state(0)
  let buttons = $state<HTMLButtonElement[]>([])

  $effect(() => {
    if (focusedIndex >= entryTiles.length) {
      focusedIndex = 0
    }
  })

  function activate(entry: SubmissionSizeEntry) {
    if (entry.isFolder) {
      onopenfolder(entry)
    } else {
      onselectfile(entry)
    }
  }

  function moveFocus(event: KeyboardEvent) {
    const last = entryTiles.length - 1
    const next = {
      ArrowRight: focusedIndex + 1,
      ArrowDown: focusedIndex + 1,
      ArrowLeft: focusedIndex - 1,
      ArrowUp: focusedIndex - 1,
      Home: 0,
      End: last,
    }[event.key]
    if (next === undefined) {
      return
    }
    event.preventDefault()
    focusedIndex = Math.min(last, Math.max(0, next))
    buttons[focusedIndex]?.focus()
  }

  /** What the visible name and size leave out, read after them. */
  function details(entry: SubmissionSizeEntry): string {
    return `, ${entry.isFolder ? "folder" : "file"}, ${shareText(entry.bytes, totalBytes)}`
  }

  function isLabeled(tile: NestedTreemapTile<MapItem>): boolean {
    return (
      tile.hasChildTiles || (tile.width >= LABEL_MIN_WIDTH_PX && tile.height >= LABEL_MIN_HEIGHT_PX)
    )
  }

  function placement(tile: NestedTreemapTile<MapItem>): string {
    return [
      `left: ${(tile.x / width) * 100}%`,
      `top: ${(tile.y / height) * 100}%`,
      `width: calc(${(tile.width / width) * 100}% - ${TILE_GAP_PX}px)`,
      `height: calc(${(tile.height / height) * 100}% - ${TILE_GAP_PX}px)`,
    ].join("; ")
  }

  function smallerText(fileCount: number): string {
    return fileCount === 1 ? "1 smaller file" : `${fileCount} smaller files`
  }
</script>

<div
  class="treemap"
  role="group"
  aria-label="Map of {folder.path === '' ? folder.name : folder.path}"
  style:height="{height}px"
  bind:clientWidth={width}
>
  {#each entryTiles as tile, index (tile.entry.path)}
    {@const { entry } = tile}
    {@const isShown = isLabeled(tile)}
    <button
      type="button"
      class="tile"
      class:parent={tile.hasChildTiles}
      class:selected={entry.path === selectedPath}
      style={placement(tile)}
      tabindex={index === focusedIndex ? 0 : -1}
      aria-pressed={entry.isFolder ? undefined : entry.path === selectedPath}
      title="{entry.name} {formatBytes(entry.bytes)}{details(entry)}"
      bind:this={buttons[index]}
      onfocus={() => (focusedIndex = index)}
      onkeydown={moveFocus}
      onclick={() => activate(entry)}
    >
      <!-- The visible text leads the name, so a voice command can say what it reads. -->
      <span class="name" class:visually-hidden={!isShown}>
        <vscode-icon name={entry.isFolder ? "folder" : "file"} aria-hidden="true"></vscode-icon>
        <span class="label">{entry.name}</span>
        {#if tile.hasChildTiles}<span class="size">{formatBytes(entry.bytes)}</span>{/if}
      </span>
      {#if !tile.hasChildTiles}
        <span class="size" class:visually-hidden={!isShown}>{formatBytes(entry.bytes)}</span>
      {/if}
      <span class="visually-hidden">{details(entry)}</span>
    </button>
  {/each}
  <!-- The table below lists these files one by one. -->
  {#each smallerTiles as tile (tile.smaller.key)}
    {@const text = `${smallerText(tile.smaller.fileCount)}, ${formatBytes(tile.smaller.bytes)}`}
    <div class="tile smaller" style={placement(tile)} title={text} aria-hidden="true">
      {#if isLabeled(tile)}<span class="label">{text}</span>{/if}
    </div>
  {/each}
</div>

<style>
  .treemap {
    position: relative;
    margin: var(--tmc-space-2) 0;
  }
  .tile {
    position: absolute;
    box-sizing: border-box;
    display: flex;
    flex-direction: column;
    align-items: flex-start;
    gap: 2px;
    padding: var(--tmc-space-1) var(--tmc-space-2);
    overflow: hidden;
    border: 1px solid var(--tmc-surface-border);
    background: var(--tmc-list-hover);
    color: inherit;
    font: inherit;
    text-align: start;
    cursor: pointer;
  }
  .tile.parent {
    padding-top: 2px;
    background: var(--tmc-banner-background);
  }
  .tile.parent .size,
  .tile.smaller {
    color: var(--tmc-fg-muted);
  }
  .tile.smaller {
    border-style: dashed;
    cursor: default;
  }
  .tile.selected {
    background: var(--tmc-list-active);
    color: var(--tmc-list-active-foreground);
    outline: 1px dashed var(--tmc-hc-active-outline);
    outline-offset: -3px;
  }
  button.tile:hover {
    border-color: var(--tmc-list-focus-outline);
  }
  .tile:focus-visible {
    z-index: 1;
    outline: 2px solid var(--tmc-focus-border);
    outline-offset: -2px;
  }
  .name {
    display: flex;
    align-items: center;
    gap: var(--tmc-space-1);
    max-width: 100%;
    white-space: nowrap;
  }
  .label {
    min-width: 0;
    max-width: 100%;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .name > vscode-icon,
  .size {
    flex: none;
  }
  .size {
    font-variant-numeric: tabular-nums;
  }
</style>
