<script lang="ts" module>
  import type { SidebarExerciseAction } from "../../../../shared/lib"

  const ACTION_LABELS: Record<SidebarExerciseAction, string> = {
    open: "Open Exercise",
    runProgram: "Run Program",
    runTests: "Run Tests",
    submit: "Submit",
    logInToSubmit: "Log In to Submit",
    nextExercise: "Next Exercise",
    courseHome: "Course Home",
    showResults: "Show Results",
    getHelp: "Get Help",
    exercisePage: "Exercise Page",
    submissionHistory: "Submission History",
    submissionSize: "Submission Size",
    modelSolution: "Model Solution",
    reset: "Reset Exercise…",
    download: "Download Exercise",
  }

  const ACTION_ICONS: Partial<Record<SidebarExerciseAction, string>> = {
    runProgram: "play",
    runTests: "beaker",
    exercisePage: "link-external",
    courseHome: "home",
  }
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
  import { runningActions } from "../../utilities/runningActions.svelte"
  import Due from "./Due.svelte"
  import ExerciseStatusIcon from "./ExerciseStatusIcon.svelte"

  type ExerciseBlock = Extract<SidebarBlock, { kind: "exercise" }>

  interface Props {
    block: SidebarBlock
    courseId: CourseIdentifier
    send: (action: SidebarAction) => void
    isPending: (action: SidebarAction) => boolean
  }

  /**
   * The pinned block at the top of the course screen: the current exercise with its two rows of
   * buttons, or the way back to one. Its heading is the view's `h1`.
   */
  let { block, courseId, send, isPending }: Props = $props()

  const noteId = $props.id()

  function exerciseAction(
    exerciseId: Extract<SidebarAction, { kind: "exercise" }>["exerciseId"],
    action: SidebarExerciseAction,
  ): SidebarAction {
    return { kind: "exercise", exerciseId, action }
  }

  /**
   * The state of a button that runs `action` on the block's exercise: Run Tests is held while the
   * grading runs, and each is pending while what it started runs.
   */
  function buttonState(exerciseBlock: ExerciseBlock, action: SidebarExerciseAction) {
    const message = exerciseAction(exerciseBlock.exerciseId, action)
    const isHeld = action === "runTests" && exerciseBlock.isRunTestsHeld
    const isTesting =
      action === "runTests" &&
      runningActions.get(ActionKeys.exercise(exerciseBlock.exerciseId))?.operation === "testing"
    return {
      icon: ACTION_ICONS[action],
      disabled: isHeld,
      "aria-describedby": isHeld && exerciseBlock.note ? noteId : undefined,
      pending: isPending(message) || isTesting,
      onclick: () => send(message),
    }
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
  {@const page = exerciseAction(id, "exercisePage")}
  {@const menuActions = block.actions.map((action, index) => ({
    label: ACTION_LABELS[action],
    isSeparated: action === "reset" && index > 0,
    onselect: () => send(exerciseAction(id, action)),
  }))}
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
    {#if block.note}
      <p class="held" id={noteId}>{block.note}</p>
    {/if}
    <div class="buttons">
      <Button
        class={block.hasExercisePage ? "half" : "whole"}
        {...buttonState(block, block.primary)}>{ACTION_LABELS[block.primary]}</Button
      >
      {#if block.hasExercisePage}
        <Button
          class="half"
          icon={ACTION_ICONS.exercisePage}
          secondary
          pending={isPending(page)}
          onclick={() => send(page)}>{ACTION_LABELS.exercisePage}</Button
        >
      {/if}
    </div>
    <div class="secondary-row">
      {#each block.buttons as { action, isAvailable } (action)}
        {#if !isAvailable}
          <!-- Holds the missing button's width, so the buttons after it stay in place. -->
          <span class="empty-slot" aria-hidden="true" inert>
            <Button secondary>{ACTION_LABELS[action]}</Button>
          </span>
        {:else}
          <Button secondary {...buttonState(block, action)}>{ACTION_LABELS[action]}</Button>
        {/if}
      {/each}
      <ActionMenu align="start" actions={menuActions} />
      {#if block.nextSteps.length > 0}
        <span class="next-steps">
          {#each block.nextSteps as step (step)}
            {@const message =
              step === "nextExercise" && block.nextExercise
                ? exerciseAction(block.nextExercise.id, "open")
                : exerciseAction(id, step)}
            <Button
              secondary
              icon={ACTION_ICONS[step]}
              icon-after={step === "nextExercise" ? "arrow-right" : undefined}
              title={step === "nextExercise" && block.nextExercise
                ? `Next: ${block.nextExercise.name}`
                : undefined}
              pending={isPending(message)}
              onclick={() => send(message)}>{ACTION_LABELS[step]}</Button
            >
          {/each}
        </span>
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
  .held {
    margin: 2px 0 0;
    font-size: 12px;
    line-height: 16px;
  }
  .secondary-row {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--tmc-space-1);
    margin: var(--tmc-space-2) 0 var(--tmc-space-1);
  }
  .empty-slot {
    visibility: hidden;
  }
  .next-steps {
    display: flex;
    flex-wrap: wrap;
    gap: var(--tmc-space-1);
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
