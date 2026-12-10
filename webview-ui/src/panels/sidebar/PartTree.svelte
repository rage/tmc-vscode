<script lang="ts">
  import { tick } from "svelte"

  import type {
    CourseIdentifier,
    ExerciseIdentifier as ExerciseId,
    SidebarAction,
    SidebarPart,
  } from "../../../../shared/lib"
  import { ExerciseIdentifier, exerciseMenuContext, partMenuContext } from "../../../../shared/lib"
  import { reducedMotion } from "../../utilities/a11y.svelte"
  import Due from "./Due.svelte"
  import ExerciseStatusIcon from "./ExerciseStatusIcon.svelte"

  interface Props {
    /** The tree's accessible name, e.g. the course's title. */
    label: string
    courseId: CourseIdentifier
    parts: SidebarPart[]
    /** Keys of the parts the student opened or closed, over each part's default. */
    toggledParts: string[]
    ontoggle: (toggledParts: string[]) => void
    send: (action: SidebarAction) => void
    isPending: (action: SidebarAction) => boolean
    onopenlink: (url: string) => void
  }

  /**
   * The course's parts and exercises as one WAI-ARIA tree: one tab stop that the selection
   * follows; arrow keys move, Right and Left open and close a part, Enter opens. Part headers
   * stick to the top while their exercises scroll.
   */
  let { label, courseId, parts, toggledParts, ontoggle, send, isPending, onopenlink }: Props =
    $props()

  const CONTEXT_MENU_INSET_PX = 24

  const idPrefix = $props.id()
  let tree = $state<HTMLElement | undefined>()
  // The row that holds the tree's one tab stop, by its `data-key`.
  let focusKey = $state<string | undefined>()

  function isOpen(part: SidebarPart): boolean {
    return part.locked === null && part.isDefaultOpen !== toggledParts.includes(part.key)
  }

  function toggle(part: SidebarPart): void {
    ontoggle(
      toggledParts.includes(part.key)
        ? toggledParts.filter((key) => key !== part.key)
        : [...toggledParts, part.key],
    )
  }

  const partKey = (part: SidebarPart) => `part:${part.key}`
  const exerciseKey = (id: ExerciseId) => `exercise:${ExerciseIdentifier.key(id)}`
  const browserKey = (part: SidebarPart) => `browser:${part.key}`

  // The rows the keyboard walks, in screen order, with what each one's keys do.
  interface Row {
    key: string
    part: SidebarPart
    activate: () => void
  }

  const rows = $derived(
    parts.flatMap((part): Row[] => {
      const header: Row = {
        key: partKey(part),
        part,
        activate: () => {
          if (part.locked === null) {
            toggle(part)
          }
        },
      }
      if (!isOpen(part)) {
        return [header]
      }
      const browserUrl = part.browserExercises?.url
      return [
        header,
        ...part.exercises.map((exercise) => ({
          key: exerciseKey(exercise.id),
          part,
          activate: () => send({ kind: "exercise", exerciseId: exercise.id, action: "open" }),
        })),
        ...(part.browserExercises && part.browserExercises.count > 0
          ? [
              {
                key: browserKey(part),
                part,
                activate: () => {
                  if (browserUrl) {
                    onopenlink(browserUrl)
                  }
                },
              },
            ]
          : []),
      ]
    }),
  )

  const currentKey = $derived(
    parts
      .filter((part) => isOpen(part))
      .flatMap((part) => part.exercises)
      .find((exercise) => exercise.isCurrent),
  )
  // A row that went away (a part closed, a course switched) hands the tab stop to the current one.
  const tabStop = $derived(
    rows.some((row) => row.key === focusKey)
      ? focusKey
      : currentKey
        ? exerciseKey(currentKey.id)
        : rows[0]?.key,
  )

  function rowElement(key: string): HTMLElement | null {
    return tree?.querySelector<HTMLElement>(`[data-key="${CSS.escape(key)}"]`) ?? null
  }

  function focusRow(key: string | undefined): void {
    if (key === undefined) {
      return
    }
    focusKey = key
    const element = rowElement(key)
    element?.focus({ preventScroll: true })
    element?.scrollIntoView({ block: "nearest" })
  }

  // Raised by hand so the menu key and Shift+F10 open the menu at the row on every platform.
  function showContextMenu(key: string): boolean {
    const element = rowElement(key)
    if (!element?.hasAttribute("data-vscode-context")) {
      return false
    }
    const box = element.getBoundingClientRect()
    element.dispatchEvent(
      new MouseEvent("contextmenu", {
        bubbles: true,
        cancelable: true,
        clientX: box.left + CONTEXT_MENU_INSET_PX,
        clientY: box.bottom,
      }),
    )
    return true
  }

  function onkeydown(event: KeyboardEvent): void {
    const index = rows.findIndex((row) => row.key === tabStop)
    const row = rows[index]
    if (!row) {
      return
    }
    const isHeader = row.key === partKey(row.part)
    const handled = (() => {
      switch (event.key) {
        case "ArrowDown":
          focusRow(rows[index + 1]?.key)
          return true
        case "ArrowUp":
          focusRow(rows[index - 1]?.key)
          return true
        case "Home":
          focusRow(rows[0]?.key)
          return true
        case "End":
          focusRow(rows.at(-1)?.key)
          return true
        case "ArrowRight":
          if (isHeader && row.part.locked === null) {
            if (isOpen(row.part)) {
              focusRow(rows[index + 1]?.key)
            } else {
              toggle(row.part)
            }
          }
          return true
        case "ArrowLeft":
          if (!isHeader) {
            focusRow(partKey(row.part))
          } else if (isOpen(row.part)) {
            toggle(row.part)
          }
          return true
        case "Enter":
        case " ":
          row.activate()
          return true
        case "ContextMenu":
          return showContextMenu(row.key)
        case "F10":
          return event.shiftKey && showContextMenu(row.key)
        default:
          return false
      }
    })()
    if (handled) {
      event.preventDefault()
      event.stopPropagation()
    }
  }

  /**
   * Opens the part `revealedPartKey` if needed and focuses the first of `exerciseIds` it lists,
   * scrolled into view; for a notice's Show.
   */
  export async function reveal(revealedPartKey: string | null, exerciseIds: ExerciseId[]) {
    const part = parts.find((candidate) => candidate.key === revealedPartKey)
    if (part && !isOpen(part) && part.locked === null) {
      toggle(part)
      await tick()
    }
    const first = exerciseIds
      .map((id) => exerciseKey(id))
      .find((key) => rows.some((row) => row.key === key))
    focusRow(first ?? (part ? partKey(part) : undefined))
  }

  /** Opens every part, or closes every one, whatever the student had toggled. */
  export function setAllOpen(shouldOpen: boolean): void {
    ontoggle(
      parts
        .filter((part) => part.locked === null && part.isDefaultOpen !== shouldOpen)
        .map((part) => part.key),
    )
  }

  /** {@link reveal}s `exerciseId` in its part. */
  export async function revealExercise(exerciseId: ExerciseId): Promise<void> {
    const key = ExerciseIdentifier.key(exerciseId)
    const part = parts.find((candidate) =>
      candidate.exercises.some((exercise) => ExerciseIdentifier.key(exercise.id) === key),
    )
    await reveal(part?.key ?? null, [exerciseId])
  }

  function browserText(count: number): string {
    return count === 1 ? "1 exercise, on the course page" : `${count} exercises, on the course page`
  }
</script>

<ul
  bind:this={tree}
  class="tree"
  role="tree"
  aria-label={label}
  {onkeydown}
  onfocusin={(event) => {
    const key = (event.target as HTMLElement).dataset.key
    if (key !== undefined) {
      focusKey = key
    }
  }}
>
  {#each parts as part (part.key)}
    {@const open = isOpen(part)}
    {@const key = partKey(part)}
    {@const reasonId = `${idPrefix}-reason-${part.key}`}
    {#if part.locked === null}
      <!-- svelte-ignore a11y_click_events_have_key_events -->
      <li
        class="row part-row"
        role="treeitem"
        aria-level={1}
        aria-expanded={open}
        aria-selected={tabStop === key}
        data-key={key}
        data-vscode-context={partMenuContext(courseId, part.key, part.menu)}
        tabindex={tabStop === key ? 0 : -1}
        onclick={() => toggle(part)}
      >
        <vscode-icon
          class="chevron"
          name={open ? "chevron-down" : "chevron-right"}
          aria-hidden="true"
        ></vscode-icon>
        <span class="label part-name">{part.name}</span>
        {#if part.due}<span class="description"><Due due={part.due} /></span>{/if}
      </li>
      {#if open}
        {#each part.exercises as exercise (ExerciseIdentifier.key(exercise.id))}
          {@const rowKey = exerciseKey(exercise.id)}
          {@const isOpening = isPending({
            kind: "exercise",
            exerciseId: exercise.id,
            action: "open",
          })}
          <!-- svelte-ignore a11y_click_events_have_key_events -->
          <li
            class={["row", "exercise-row", exercise.isCurrent && "is-current"]}
            aria-busy={isOpening ? "true" : undefined}
            role="treeitem"
            aria-level={2}
            aria-current={exercise.isCurrent ? "true" : undefined}
            aria-selected={tabStop === rowKey}
            data-key={rowKey}
            data-vscode-context={exerciseMenuContext(exercise.id, exercise.menu)}
            tabindex={tabStop === rowKey ? 0 : -1}
            onclick={() => send({ kind: "exercise", exerciseId: exercise.id, action: "open" })}
          >
            {#if isOpening && exercise.status !== "downloading"}
              <vscode-icon
                class="opening"
                name="loading"
                spin={!reducedMotion.current}
                aria-hidden="true"
              ></vscode-icon>
            {:else}
              <ExerciseStatusIcon status={exercise.status} />
            {/if}
            <!-- Named by its content: an aria-label would hide the visible status word from the name. -->
            <span class="label"
              >{exercise.name}<span class="name-suffix">, {exercise.accessibleStatus}</span></span
            >
            {#if exercise.statusText}<span class="end" aria-hidden="true"
                >{exercise.statusText}</span
              >{/if}
          </li>
        {/each}
        {#if part.browserExercises && part.browserExercises.count > 0}
          {@const url = part.browserExercises.url}
          {@const rowKey = browserKey(part)}
          <!-- svelte-ignore a11y_click_events_have_key_events -->
          <li
            class="row exercise-row is-off"
            role="treeitem"
            aria-level={2}
            aria-selected={tabStop === rowKey}
            data-key={rowKey}
            tabindex={tabStop === rowKey ? 0 : -1}
            onclick={() => url && onopenlink(url)}
          >
            <vscode-icon name="link-external" aria-hidden="true"></vscode-icon>
            <span class="label">{browserText(part.browserExercises.count)}</span>
          </li>
        {/if}
      {/if}
    {:else}
      <li
        class="row part-row is-locked"
        role="treeitem"
        aria-level={1}
        aria-disabled="true"
        aria-label="{part.name}, locked"
        aria-selected={tabStop === key}
        aria-describedby={part.locked.reason ? reasonId : undefined}
        data-key={key}
        tabindex={tabStop === key ? 0 : -1}
      >
        <vscode-icon class="chevron" name="lock" aria-hidden="true"></vscode-icon>
        <span class="label">{part.name}</span>
      </li>
      {#if part.locked.reason}
        <li class="reason" id={reasonId} role="presentation">{part.locked.reason}</li>
      {/if}
    {/if}
  {/each}
</ul>

<style>
  .tree {
    list-style: none;
    margin: 0;
    padding: 0;
  }
  .row {
    position: relative;
    display: flex;
    align-items: center;
    gap: 6px;
    height: var(--tmc-list-row-height);
    padding: 0 var(--tmc-space-edge-end) 0 var(--tmc-space-edge);
    white-space: nowrap;
    cursor: pointer;
    /* Clears the part header stuck above. */
    scroll-margin-top: var(--tmc-list-row-height);
  }
  .row:hover {
    background: var(--tmc-list-hover);
  }
  .row:focus {
    outline: none;
  }
  .row:focus-visible {
    outline: 1px solid var(--tmc-list-focus-outline);
    outline-offset: -1px;
  }
  /* Every part header sticks, so the part on screen always names itself; the later one covers. */
  .part-row {
    position: sticky;
    top: 0;
    z-index: 1;
    background: var(--tmc-sidebar-background);
    scroll-margin-top: 0;
  }
  /* Stays opaque on hover, or the rows scrolling under the stuck header show through. */
  .part-row:hover {
    background: linear-gradient(var(--tmc-list-hover) 0 0) var(--tmc-sidebar-background);
  }
  .exercise-row {
    padding-left: calc(var(--tmc-space-edge) + var(--tmc-list-row-height));
  }
  .exercise-row::before {
    content: "";
    position: absolute;
    top: 0;
    bottom: 0;
    left: calc(var(--tmc-space-edge) + 3px);
    border-left: 1px solid var(--tmc-indent-guide);
  }
  .chevron {
    flex: none;
    margin: 0 4px 0 -4px;
  }
  .label {
    flex: 0 1 auto;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  /* Read with the name but not shown; in-flow, so Chrome adds no space before the comma. */
  .name-suffix {
    font-size: 0;
  }
  .part-name {
    font-weight: 600;
  }
  .description {
    flex: none;
    font-size: 12px;
  }
  .end {
    flex: none;
    margin-left: auto;
    padding-left: var(--tmc-space-2);
    font-size: 12px;
    font-variant-numeric: tabular-nums;
  }
  .opening {
    flex: none;
    color: var(--tmc-icon-foreground);
  }
  .is-current {
    background: var(--tmc-list-current);
    outline: 1px solid var(--tmc-hc-active-outline);
    outline-offset: -1px;
  }
  /* A bar the tint cannot lose to a dark theme's near-identical list backgrounds. */
  .is-current::after {
    content: "";
    position: absolute;
    top: 0;
    bottom: 0;
    left: 0;
    width: 3px;
    background: var(--tmc-focus-border);
  }
  .is-current .label {
    font-weight: 600;
  }
  .is-off .label,
  .is-off vscode-icon {
    color: var(--tmc-fg-muted);
  }
  .is-locked {
    cursor: default;
  }
  .is-locked:hover {
    background: var(--tmc-sidebar-background);
  }
  .reason {
    padding: 0 var(--tmc-space-edge-end) 5px
      calc(var(--tmc-space-edge) + var(--tmc-list-row-height));
    font-size: 12px;
    line-height: 16px;
  }
</style>
