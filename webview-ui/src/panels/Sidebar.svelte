<script lang="ts">
  import { onDestroy, tick, untrack } from "svelte"

  import type {
    ExerciseIdentifier,
    RunnableCommand,
    SidebarAction,
    SidebarPanel,
    SidebarState,
  } from "../../../shared/lib"
  import { CourseIdentifier } from "../../../shared/lib"
  import Button from "../components/Button.svelte"
  import Spinner from "../components/Spinner.svelte"
  import { addMessageListener } from "../utilities/script"
  import { uiState } from "../utilities/uiState.svelte"
  import { vscode } from "../utilities/vscode"
  import CourseBar from "./sidebar/CourseBar.svelte"
  import EmptyScreen from "./sidebar/EmptyScreen.svelte"
  import ExerciseBlock from "./sidebar/ExerciseBlock.svelte"
  import PartTree from "./sidebar/PartTree.svelte"
  import { isSidebarActionPending, sendSidebarAction } from "./sidebar/sidebarActions"
  import SidebarNotices from "./sidebar/SidebarNotices.svelte"

  interface Props {
    panel: SidebarPanel
    initialState: SidebarState | undefined
  }

  /**
   * The TestMyCode sidebar view. On the course screen it has three fixed zones: the pinned
   * exercise block, the pinned course bar and the one list that scrolls.
   */
  const { panel, initialState }: Props = $props()

  // Both seed the screen once; App remounts it for a new panel, and later states arrive as messages.
  let sidebarState = $state.raw<SidebarState | undefined>(untrack(() => initialState))
  const listeningPanel = untrack(() => panel)
  addMessageListener(listeningPanel, (message) => {
    if (message.type === "sidebarState") {
      sidebarState = message.state
    } else if (message.type === "sidebarPartsOpen") {
      tree?.setAllOpen(message.isOpen)
    } else if (message.type === "sidebarRevealExercise") {
      void tree?.revealExercise(message.exerciseId)
    }
  })

  // Parts opened or closed over their defaults, per course.
  const toggledParts = uiState<Record<string, string[]>>("toggledParts", {})
  const listScrollTop = uiState<number>("listScrollTop", 0)

  let list = $state<HTMLElement | undefined>()
  let tree = $state<PartTree | undefined>()

  const send = (action: SidebarAction) => sendSidebarAction(listeningPanel, action)
  const isPending = isSidebarActionPending

  function openLink(url: string) {
    vscode.postMessage({ type: "openLinkInBrowser", url })
  }

  function runCommand(command: RunnableCommand) {
    vscode.postMessage({ type: "runCommand", command })
  }

  function reveal(partKey: string | null, exerciseIds: ExerciseIdentifier[]) {
    void tree?.reveal(partKey, exerciseIds)
  }

  let scrollSaveTimeout: ReturnType<typeof setTimeout> | undefined
  function saveListScroll() {
    clearTimeout(scrollSaveTimeout)
    scrollSaveTimeout = setTimeout(() => {
      if (list) {
        listScrollTop.current = list.scrollTop
      }
    }, 200)
  }

  onDestroy(() => clearTimeout(scrollSaveTimeout))

  // The list exists only once a course state has arrived, which can be after mount.
  let isScrollRestored = false
  $effect(() => {
    if (list && !isScrollRestored) {
      isScrollRestored = true
      const element = list
      void tick().then(() => {
        element.scrollTop = listScrollTop.current
      })
    }
  })
</script>

<div class="sidebar">
  {#if sidebarState === undefined}
    <!-- The host sends the state with the panel; this lasts only until it arrives. -->
  {:else if sidebarState.screen === "starting"}
    <div class="message">
      <h1 class="visually-hidden">TestMyCode</h1>
      <Spinner label="Starting TestMyCode…" />
    </div>
  {:else if sidebarState.screen === "degraded"}
    <div class="message">
      <h1>TestMyCode could not start</h1>
      <p>Its tools failed to load. The details say what went wrong and how to fix it.</p>
      <div class="actions">
        <Button onclick={() => runCommand("tmc.viewInitializationErrorHelp")}>Show Details</Button>
        <Button secondary onclick={() => runCommand("workbench.action.restartExtensionHost")}
          >Try Again</Button
        >
        <Button secondary onclick={() => runCommand("tmc.logs")}>Show Logs</Button>
      </div>
    </div>
  {:else if sidebarState.screen === "loggedOut" || sidebarState.screen === "noCourse"}
    <EmptyScreen view={sidebarState} {send} {isPending} onopenlink={openLink} />
  {:else}
    {@const { course, parts } = sidebarState}
    {@const courseKey = CourseIdentifier.key(course.id)}
    <ExerciseBlock block={sidebarState.block} courseId={course.id} {send} {isPending} />
    <div class="lower">
      <CourseBar
        {course}
        courses={sidebarState.courses}
        account={sidebarState.account}
        switchClosesOpenFolder={sidebarState.switchClosesOpenFolder}
        {send}
        {isPending}
        onopenlink={openLink}
      />
      <div class="list" bind:this={list} onscroll={saveListScroll}>
        <SidebarNotices
          notices={sidebarState.notices}
          courseId={course.id}
          {send}
          {isPending}
          onreveal={reveal}
        />
        <PartTree
          bind:this={tree}
          label="Exercises"
          courseId={course.id}
          {parts}
          toggledParts={toggledParts.current[courseKey] ?? []}
          ontoggle={(next) => {
            toggledParts.current = { ...toggledParts.current, [courseKey]: next }
          }}
          {send}
          {isPending}
          onopenlink={openLink}
        />
        {#if course.softDeadlinePenalty}
          <p class="footnote">{course.softDeadlinePenalty}</p>
        {/if}
      </div>
    </div>
  {/if}
</div>

<style>
  /* The view fills the side bar edge to edge; the list, not the page, scrolls. */
  :global(body:has(.sidebar)) {
    padding: 0;
    overflow: hidden;
    scrollbar-gutter: auto;
  }
  :global(main:has(.sidebar) > .container) {
    max-width: none;
    padding: 0;
  }
  .sidebar {
    display: flex;
    flex-direction: column;
    height: 100vh;
    background: var(--tmc-sidebar-background);
  }
  .lower {
    position: relative;
    flex: 1;
    min-height: 0;
    display: flex;
    flex-direction: column;
  }
  .list {
    flex: 1;
    min-height: 0;
    overflow-y: auto;
    /* A scrollbar coming and going would rewrap the notices and move every row under them. */
    scrollbar-gutter: stable;
    padding-bottom: 10px;
  }
  .footnote {
    margin: var(--tmc-space-3) var(--tmc-space-edge-end) 0 var(--tmc-space-edge);
    color: var(--tmc-fg-muted);
    font-size: 12px;
  }
  .message {
    padding: 20px var(--tmc-space-edge-end) 0 var(--tmc-space-edge);
  }
  .message h1 {
    margin: 0 0 var(--tmc-space-2);
    font-size: var(--tmc-font-size-body);
  }
  .message p {
    margin: 0 0 var(--tmc-space-3);
  }
</style>
