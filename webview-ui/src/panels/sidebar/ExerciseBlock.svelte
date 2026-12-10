<script lang="ts" module>
  import type { SidebarExerciseAction } from "../../../../shared/lib"

  const ACTION_LABELS: Record<SidebarExerciseAction, string> = {
    open: "Open Exercise",
    runTests: "Run Tests",
    submit: "Submit",
    logInToSubmit: "Log In to Submit",
    nextExercise: "Next Exercise",
    showResults: "Show Results",
    getHelp: "Get Help",
    exercisePage: "Exercise Page",
    submissionHistory: "Submission History",
    submissionSize: "Submission Size",
    modelSolution: "Model Solution",
    reset: "Reset Exercise…",
    download: "Download",
  }

  /** How many of the block's text actions show as buttons; the rest go behind "…". */
  const VISIBLE_TEXT_ACTIONS = 2
</script>

<script lang="ts">
  import type {
    CourseIdentifier,
    SidebarAction,
    SidebarBlock,
    SidebarDue,
  } from "../../../../shared/lib"
  import { ActionKeys, exerciseMenuContext } from "../../../../shared/lib"
  import ActionMenu from "../../components/ActionMenu.svelte"
  import Button from "../../components/Button.svelte"
  import TextButton from "../../components/TextButton.svelte"
  import { runningActions } from "../../utilities/runningActions.svelte"
  import Due from "./Due.svelte"
  import ExerciseStatusIcon from "./ExerciseStatusIcon.svelte"

  interface Props {
    block: SidebarBlock
    courseId: CourseIdentifier
    send: (action: SidebarAction) => void
    isPending: (action: SidebarAction) => boolean
  }

  /**
   * The pinned block at the top of the course screen: the current exercise with its two
   * buttons and text actions, or the way back to one. Its heading is the view's `h1`.
   */
  let { block, courseId, send, isPending }: Props = $props()

  function exerciseAction(
    exerciseId: Extract<SidebarAction, { kind: "exercise" }>["exerciseId"],
    action: SidebarExerciseAction,
  ): SidebarAction {
    return { kind: "exercise", exerciseId, action }
  }

  /** What the continue block's one button does; null when it has nothing to offer. */
  function continueAction(
    continueBlock: Extract<SidebarBlock, { kind: "continue" }>,
  ): SidebarAction | null {
    if (continueBlock.exercise) {
      return exerciseAction(continueBlock.exercise.id, "open")
    }
    return continueBlock.isWorkspaceOpen
      ? null
      : { kind: "course", courseId, action: "openCourseWorkspace" }
  }
</script>

{#snippet placeAndDue(partName: string | null, due: SidebarDue | null)}
  {#if partName}{partName}{/if}{#if partName && due}{", "}{/if}{#if due}<Due {due} />{/if}
{/snippet}

{#if block.kind === "exercise"}
  {@const id = block.exerciseId}
  {@const run = exerciseAction(id, "runTests")}
  {@const isTesting =
    isPending(run) || runningActions.get(ActionKeys.exercise(id))?.operation === "testing"}
  {@const right =
    block.rightButton === "nextExercise"
      ? block.nextExercise && exerciseAction(block.nextExercise.id, "open")
      : exerciseAction(id, block.rightButton)}
  {@const textActions = block.actions.filter((action) => action !== "reset")}
  {@const visibleActions = textActions.slice(0, VISIBLE_TEXT_ACTIONS)}
  {@const menuActions = [
    ...textActions.slice(VISIBLE_TEXT_ACTIONS).map((action) => ({
      label: ACTION_LABELS[action],
      onselect: () => send(exerciseAction(id, action)),
    })),
    ...(block.actions.includes("reset")
      ? [
          {
            label: ACTION_LABELS.reset,
            isSeparated: textActions.length > VISIBLE_TEXT_ACTIONS,
            onselect: () => send(exerciseAction(id, "reset")),
          },
        ]
      : []),
  ]}
  <section
    class="block"
    aria-label="Current exercise"
    data-vscode-context={exerciseMenuContext(id, block.menu)}
  >
    {#if block.status === "grading"}
      <vscode-progress-bar class="busy" aria-label="Submitting {block.name}"></vscode-progress-bar>
    {/if}
    <div class="head">
      <h1 class="name">{block.name}</h1>
      {#if block.partName || block.due}
        <span class="meta">{@render placeAndDue(block.partName, block.due)}</span>
      {/if}
    </div>
    <p class="state">
      <span class="state-icon"><ExerciseStatusIcon status={block.status} /></span>
      <span>{block.statusLine}</span>
    </p>
    <div class="buttons">
      <Button
        class="half"
        icon="beaker"
        secondary={block.primary !== "runTests"}
        pending={isTesting}
        onclick={() => send(run)}>Run Tests</Button
      >
      {#if right}
        <Button
          class="half"
          icon={block.rightButton === "nextExercise" ? undefined : "cloud-upload"}
          icon-after={block.rightButton === "nextExercise" ? "arrow-right" : undefined}
          secondary={block.primary !== "right"}
          pending={block.rightButton === "submit"
            ? block.status === "grading" || isPending(right)
            : isPending(right)}
          onclick={() => send(right)}>{ACTION_LABELS[block.rightButton]}</Button
        >
      {/if}
    </div>
    <div class="text-actions">
      {#each visibleActions as action (action)}
        {@const message = exerciseAction(id, action)}
        <TextButton pending={isPending(message)} onclick={() => send(message)}
          >{ACTION_LABELS[action]}</TextButton
        >
      {/each}
      <ActionMenu align="start" actions={menuActions} />
      {#if block.rightButton !== "nextExercise" && block.nextExercise}
        {@const next = exerciseAction(block.nextExercise.id, "open")}
        <TextButton
          class="next"
          iconEnd="arrow-right"
          title="Next: {block.nextExercise.name}"
          pending={isPending(next)}
          onclick={() => send(next)}>Next Exercise</TextButton
        >
      {/if}
    </div>
  </section>
{:else}
  {@const exercise = block.exercise}
  {@const open = continueAction(block)}
  <section class="block" aria-label="Current exercise">
    <div class="head">
      <h1 class="name">
        {exercise ? `Continue with ${exercise.name}` : "No exercises left to do"}
      </h1>
    </div>
    {#if exercise && (exercise.partName || exercise.due)}
      <p class="state meta">{@render placeAndDue(exercise.partName, exercise.due)}</p>
    {/if}
    {#if open}
      <div class="buttons">
        <Button
          class="whole"
          icon={block.isWorkspaceOpen ? "go-to-file" : "folder-opened"}
          pending={isPending(open)}
          onclick={() => send(open)}
          >{block.isWorkspaceOpen ? "Open Exercise" : "Open Course Workspace"}</Button
        >
      </div>
      {#if block.closesOpenFolder && !block.isWorkspaceOpen}
        <p class="note">The folder you have open now closes when the course opens.</p>
      {/if}
    {/if}
  </section>
{/if}

<style>
  .block {
    position: relative;
    flex: none;
    padding: 10px var(--tmc-space-edge-end) 6px var(--tmc-space-edge);
    border-bottom: 1px solid var(--tmc-section-header-border);
    container-type: inline-size;
  }
  .busy {
    position: absolute;
    inset: 0 0 auto;
  }
  .head {
    display: flex;
    align-items: baseline;
    gap: var(--tmc-space-2);
    min-height: 20px;
  }
  .name {
    flex: 1 1 auto;
    min-width: 0;
    margin: 0;
    font-size: var(--tmc-font-size-body);
    line-height: 20px;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .meta {
    flex: none;
    max-width: 60%;
    font-size: 12px;
    color: var(--tmc-fg-muted);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .state {
    display: flex;
    align-items: center;
    gap: 6px;
    min-height: 20px;
    margin: 2px 0 0;
  }
  p.meta {
    max-width: none;
  }
  .state-icon {
    display: inline-flex;
    flex: none;
  }
  /* The sentence matters more than its icon when the side bar is narrow. */
  @container (max-width: 240px) {
    .state-icon {
      display: none;
    }
  }
  .buttons {
    display: flex;
    gap: var(--tmc-space-2);
    margin-top: var(--tmc-space-2);
  }
  .buttons :global(.half) {
    flex: 1 1 0;
    min-width: 0;
  }
  .buttons :global(.whole) {
    flex: 1;
  }
  .text-actions {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    /* Keeps the 22px "…" clear of its neighbors (WCAG 2.5.8 target spacing). */
    gap: 2px;
    margin: var(--tmc-space-1) -6px 0;
  }
  .text-actions :global(.next) {
    margin-left: auto;
  }
  .note {
    margin: 6px 0 4px;
    font-size: 12px;
    line-height: 16px;
    color: var(--tmc-fg-muted);
  }
  /* High Contrast draws every button as an outline; the primary one is inverted to stand out. */
  :global(body.vscode-high-contrast) .buttons :global(vscode-button:not([secondary])) {
    --vscode-button-background: var(--vscode-foreground);
    --vscode-button-foreground: var(--tmc-sidebar-background);
    --vscode-button-hoverBackground: var(--vscode-foreground);
    font-weight: 600;
  }
</style>
