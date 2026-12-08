<script lang="ts">
  import { tick } from "svelte"

  import type {
    SidebarAccount,
    SidebarAction,
    SidebarCourseEntry,
    SidebarState,
  } from "../../../../shared/lib"
  import { CourseIdentifier } from "../../../../shared/lib"
  import type { MenuAction } from "../../components/ActionMenu.svelte"
  import ActionMenu from "../../components/ActionMenu.svelte"
  import SegmentedMeter from "../../components/SegmentedMeter.svelte"
  import TextButton from "../../components/TextButton.svelte"

  type CourseScreen = Extract<SidebarState, { screen: "course" }>

  interface Props {
    course: CourseScreen["course"]
    courses: SidebarCourseEntry[]
    account: SidebarAccount | null
    switchClosesOpenFolder: boolean
    send: (action: SidebarAction) => void
    isPending: (action: SidebarAction) => boolean
    onopenlink: (url: string) => void
  }

  /**
   * The pinned course bar: a dropdown naming the shown course, its segmented points meter and a
   * menu of course actions. The dropdown opens the course list as a popover over the exercise
   * list, which dims behind it; Escape or a click outside closes it.
   */
  let { course, courses, account, switchClosesOpenFolder, send, isPending, onopenlink }: Props =
    $props()

  const popoverId = $props.id()
  // Not saved with the UI state: the view always shows again with the list closed.
  let isOpen = $state(false)
  let trigger = $state<HTMLButtonElement | undefined>()
  let popover = $state<HTMLElement | undefined>()
  const listboxId = `${popoverId}-courses`
  let focusedOption = $state<string | undefined>()
  let problemActionTops = $state<Record<string, number>>({})
  const optionTabStop = $derived(
    focusedOption ??
      CourseIdentifier.key((courses.find((entry) => entry.isShown) ?? courses[0])?.id ?? course.id),
  )

  const groups = $derived(
    [
      { label: "MOOC.fi", entries: courses.filter((entry) => entry.backend === "mooc") },
      { label: "TMC (legacy)", entries: courses.filter((entry) => entry.backend === "tmc") },
    ].filter((group) => group.entries.length > 0),
  )

  const COURSE_ACTION_LABELS = {
    downloadAllExercises: "Download All Exercises",
    closeCompletedExercises: "Close Completed Exercises",
    findCourseOnline: "Find Course Online",
    removeCourse: "Remove Course…",
  } as const

  const menuActions = $derived<MenuAction[]>([
    ...(course.materialUrl
      ? [{ label: "Open Course Material", onselect: () => onopenlink(course.materialUrl!) }]
      : []),
    ...course.actions.map((action) => ({
      label: COURSE_ACTION_LABELS[action],
      isSeparated: action === "removeCourse",
      onselect: () => send({ kind: "course", courseId: course.id, action }),
    })),
  ])

  function options(): HTMLElement[] {
    return [...(popover?.querySelectorAll<HTMLElement>("[role=option]") ?? [])]
  }

  async function open() {
    isOpen = true
    await tick()
    options()
      .find((option) => option.dataset.option === optionTabStop)
      ?.focus()
    measureProblemActions()
  }

  // Each problem button's offset in the scroller, level with the bottom line of its course's row.
  function measureProblemActions() {
    const tops: Record<string, number> = {}
    for (const option of options()) {
      const key = option.dataset.option
      if (key !== undefined) {
        tops[key] = option.offsetTop + option.offsetHeight - 27
      }
    }
    problemActionTops = tops
  }

  function close({ restoreFocus }: { restoreFocus: boolean }) {
    isOpen = false
    focusedOption = undefined
    if (restoreFocus) {
      trigger?.focus()
    }
  }

  function choose(entry: SidebarCourseEntry) {
    close({ restoreFocus: true })
    if (!entry.isShown) {
      send({ kind: "selectCourse", courseId: entry.id })
    }
  }

  function onTriggerKeydown(event: KeyboardEvent) {
    if (!isOpen && (event.key === "ArrowDown" || event.key === "ArrowUp")) {
      event.preventDefault()
      void open()
    }
  }

  function onPopoverKeydown(event: KeyboardEvent) {
    if (event.key === "Escape") {
      event.preventDefault()
      event.stopPropagation()
      close({ restoreFocus: true })
      return
    }
    const all = options()
    const index = all.indexOf(document.activeElement as HTMLElement)
    if (index === -1) {
      return
    }
    const move = (to: number) => {
      event.preventDefault()
      const option = all[Math.min(all.length - 1, Math.max(0, to))]
      focusedOption = option?.dataset.option
      option?.focus()
    }
    switch (event.key) {
      case "ArrowDown":
        move(index + 1)
        break
      case "ArrowUp":
        move(index - 1)
        break
      case "Home":
        move(0)
        break
      case "End":
        move(all.length - 1)
        break
      default:
    }
  }

  function isInside(target: EventTarget | null): boolean {
    return (
      target instanceof Node && (popover?.contains(target) || trigger?.contains(target)) === true
    )
  }

  function closeOnOutsidePointer(event: PointerEvent) {
    if (
      isOpen &&
      !event.composedPath().some((target) => target === trigger || target === popover)
    ) {
      close({ restoreFocus: false })
    }
  }

  function problemActionOf({ id, problem }: SidebarCourseEntry): SidebarAction | null {
    switch (problem?.action) {
      case "enrollAgain":
        return { kind: "enrollAgain", courseId: id }
      case "removeCourse":
        return { kind: "course", courseId: id, action: "removeCourse" }
      default:
        return null
    }
  }

  function accountName({ name, email }: SidebarAccount): string | null {
    return name ?? email
  }

  function entryLabel(entry: SidebarCourseEntry): string {
    return [
      entry.distinction ? `${entry.title} (${entry.distinction})` : entry.title,
      entry.isOpenNow && "open now",
      entry.problem
        ? entry.problem.text
        : `${entry.awardedPoints} of ${entry.availablePoints} points`,
    ]
      .filter(Boolean)
      .join(", ")
  }
</script>

<svelte:document onpointerdown={closeOnOutsidePointer} />

<div class="course-bar">
  <div class="picker-row">
    <button
      bind:this={trigger}
      type="button"
      class="picker"
      aria-haspopup="listbox"
      aria-expanded={isOpen}
      aria-controls={isOpen ? listboxId : undefined}
      onclick={() => (isOpen ? close({ restoreFocus: false }) : open())}
      onkeydown={onTriggerKeydown}
    >
      <span class="picker-title">{course.title}</span>
      <vscode-icon name={isOpen ? "chevron-up" : "chevron-down"} aria-hidden="true"></vscode-icon>
    </button>
    <ActionMenu label="Course Actions" actions={menuActions} />
  </div>
  <SegmentedMeter
    label="Course points"
    awarded={course.awardedPoints}
    available={course.availablePoints}
    segments={course.segments}
  />
</div>

{#if isOpen}
  <div class="scrim" aria-hidden="true"></div>
  <!-- Handles the keys of the options and buttons inside it. -->
  <!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
  <div
    bind:this={popover}
    id={popoverId}
    class="popover"
    role="group"
    aria-label="Course list"
    onkeydown={onPopoverKeydown}
    onfocusout={(event) => {
      if (!isInside(event.relatedTarget)) {
        close({ restoreFocus: false })
      }
    }}
  >
    <div class="popover-scroll">
      {#if switchClosesOpenFolder}
        <p class="hint">Choose a course to open it. The course that is open now closes.</p>
      {/if}
      <div id={listboxId} class="courses" role="listbox" aria-label="Courses">
        {#each groups as group, groupIndex (group.label)}
          {@const labelId = `${popoverId}-group-${groupIndex}`}
          <div role="group" aria-labelledby={labelId}>
            <div class="group-label" id={labelId} role="presentation">{group.label}</div>
            {#each group.entries as entry (CourseIdentifier.key(entry.id))}
              {@const key = CourseIdentifier.key(entry.id)}
              <div
                class={["course-option", entry.isShown && "is-shown"]}
                role="option"
                aria-selected={entry.isShown}
                aria-label={entryLabel(entry)}
                tabindex={key === optionTabStop ? 0 : -1}
                data-option={key}
                onclick={() => choose(entry)}
                onkeydown={(event) => {
                  if (event.key === "Enter" || event.key === " ") {
                    event.preventDefault()
                    choose(entry)
                  }
                }}
              >
                <span class="line">
                  {#if entry.problem}<vscode-icon class="warning" name="warning" aria-hidden="true"
                    ></vscode-icon>{/if}
                  <span class="course-title"
                    >{entry.title}{#if entry.distinction}<span class="muted">
                        {entry.distinction}</span
                      >{/if}</span
                  >
                  {#if entry.isOpenNow}<span class="muted small">Open now</span>{/if}
                </span>
                {#if entry.problem}
                  <span class="line small muted problem-text">{entry.problem.text}</span>
                {:else}
                  <span class="line muted" aria-hidden="true">
                    <SegmentedMeter
                      label="Points"
                      awarded={entry.awardedPoints}
                      available={entry.availablePoints}
                      segments={entry.segments}
                    />
                  </span>
                {/if}
              </div>
            {/each}
          </div>
        {/each}
      </div>
      <!-- A listbox option holds no buttons, so each problem's button sits over its row from here. -->
      {#each courses as entry (CourseIdentifier.key(entry.id))}
        {@const problemAction = problemActionOf(entry)}
        {@const top = problemActionTops[CourseIdentifier.key(entry.id)]}
        {#if entry.problem && problemAction}
          <span class="problem-action" style:top={top === undefined ? undefined : `${top}px`}>
            <TextButton
              isLink
              pending={isPending(problemAction)}
              onclick={() => {
                close({ restoreFocus: true })
                send(problemAction)
              }}
              >{entry.problem.action === "enrollAgain"
                ? "Enroll Again"
                : "Remove Course"}</TextButton
            >
          </span>
        {/if}
      {/each}
      <hr />
      <button
        type="button"
        class="add-course"
        onclick={() => {
          close({ restoreFocus: true })
          send({ kind: "addCourse" })
        }}
      >
        <vscode-icon name="add" aria-hidden="true"></vscode-icon>Add Course
      </button>
    </div>
    <div class="account">
      <vscode-icon name="account" aria-hidden="true"></vscode-icon>
      {#if account}
        <span class="account-name"
          >{accountName(account) ?? ""}
          <span class="muted small">MOOC.fi account</span></span
        >
        <TextButton pending={isPending({ kind: "logOut" })} onclick={() => send({ kind: "logOut" })}
          >Log Out</TextButton
        >
      {:else}
        <span class="account-name muted">Not logged in</span>
        <TextButton pending={isPending({ kind: "logIn" })} onclick={() => send({ kind: "logIn" })}
          >Log In</TextButton
        >
      {/if}
    </div>
  </div>
{/if}

<style>
  .course-bar {
    flex: none;
    display: flex;
    flex-direction: column;
    gap: var(--tmc-space-2);
    padding: 10px var(--tmc-space-edge-end) 8px var(--tmc-space-edge);
  }
  .picker-row {
    position: relative;
    z-index: 3;
    display: flex;
    align-items: center;
    gap: 2px;
  }
  .picker {
    flex: 1;
    min-width: 0;
    display: flex;
    align-items: center;
    gap: 6px;
    height: 26px;
    padding: 0 4px 0 8px;
    border: 1px solid var(--tmc-dropdown-border);
    border-radius: var(--tmc-radius);
    background: var(--tmc-dropdown-background);
    color: var(--tmc-dropdown-foreground);
    font: inherit;
    text-align: start;
    cursor: pointer;
  }
  .picker[aria-expanded="true"],
  .picker:focus-visible {
    outline: 1px solid var(--tmc-focus-border);
    outline-offset: -1px;
    border-color: var(--tmc-focus-border);
  }
  .picker-title {
    flex: 1;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .scrim {
    position: absolute;
    inset: 0;
    z-index: 2;
    background: color-mix(in srgb, var(--tmc-sidebar-background) 65%, transparent);
  }
  .popover {
    position: absolute;
    z-index: 3;
    /* Hangs from the picker: the course bar's top padding plus the picker's height. */
    top: 38px;
    left: var(--tmc-space-edge);
    right: var(--tmc-space-edge-end);
    max-height: calc(100% - 38px - var(--tmc-space-2));
    display: flex;
    flex-direction: column;
    border: 1px solid var(--tmc-menu-border);
    border-radius: var(--tmc-radius);
    background: var(--tmc-menu-background);
    color: var(--tmc-menu-foreground);
    box-shadow: 0 2px 8px var(--tmc-menu-shadow);
  }
  .popover:focus {
    outline: none;
  }
  .popover-scroll {
    position: relative;
    flex: 1 1 auto;
    min-height: 0;
    overflow-y: auto;
    padding: var(--tmc-space-1) 0;
  }
  .hint {
    margin: 2px 0 2px;
    padding: 0 10px;
    font-size: 12px;
    line-height: 16px;
    color: var(--tmc-fg-muted);
  }
  .group-label {
    margin: 0;
    padding: 6px 10px 2px;
    font-size: 12px;
    font-weight: normal;
    letter-spacing: normal;
    text-transform: none;
    color: var(--tmc-fg-muted);
  }
  .course-option,
  .add-course {
    display: flex;
    width: 100%;
    border: 1px solid transparent;
    background: none;
    color: inherit;
    font: inherit;
    text-align: start;
    cursor: pointer;
  }
  .course-option {
    box-sizing: border-box;
    flex-direction: column;
    gap: 3px;
    padding: 4px 10px 7px;
  }
  .course-option:hover,
  .add-course:hover {
    background: var(--tmc-list-hover);
  }
  .course-option.is-shown {
    background: var(--tmc-list-current);
    border-color: var(--tmc-hc-active-outline);
  }
  .course-option:focus-visible,
  .add-course:focus-visible {
    outline: 1px solid var(--tmc-list-focus-outline);
    outline-offset: -1px;
  }
  .line {
    display: flex;
    align-items: center;
    gap: 6px;
    min-height: 20px;
    width: 100%;
  }
  .line > :global(.segmented-meter) {
    flex: 1;
  }
  .course-title {
    flex: 1;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .problem-text {
    padding-right: 7em;
  }
  .problem-action {
    position: absolute;
    right: 4px;
  }
  .warning {
    color: var(--tmc-status-warning);
  }
  .muted {
    color: var(--tmc-fg-muted);
  }
  .small {
    font-size: 12px;
  }
  hr {
    margin: var(--tmc-space-1) 0;
    border: 0;
    border-top: 1px solid var(--tmc-menu-border);
  }
  .add-course {
    align-items: center;
    gap: 6px;
    height: var(--tmc-list-row-height);
    padding: 0 10px;
  }
  .account {
    flex: none;
    display: flex;
    align-items: center;
    gap: 6px;
    padding: 4px 4px 4px 10px;
    border-top: 1px solid var(--tmc-menu-border);
  }
  .account-name {
    flex: 1;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
</style>
