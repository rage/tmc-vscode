<script lang="ts" module>
  /** A labelled button in an `ActionBar`. */
  export interface BarAction {
    label: string
    onclick: () => void
    /** A codicon name; shown only when every action in the bar has one. */
    icon?: string | undefined
    disabled?: boolean | undefined
    /** Sent and not yet done: disabled, with a spinner in place of its icon. */
    pending?: boolean | undefined
    /** Tells the button apart across label changes, so it keeps focus; the label by default. */
    key?: string | undefined
  }
</script>

<script lang="ts">
  import Button from "./Button.svelte"

  interface Props {
    /** The state's next step; absent when there is none to suggest. */
    primary?: BarAction | undefined
    /** At most three; anything more belongs in the panel header's `ActionMenu`. */
    secondary?: [] | [BarAction] | [BarAction, BarAction] | [BarAction, BarAction, BarAction]
  }

  /**
   * The button row of a screen state: one primary and up to two secondary buttons. Close is
   * never one of them, as the tab and the header already close the panel.
   */
  let { primary, secondary = [] }: Props = $props()

  const shown = $derived(primary ? [primary, ...secondary] : secondary)
  const hasIcons = $derived(shown.every((action) => action.icon !== undefined))
</script>

{#if shown.length > 0}
  <div class="action-bar">
    {#if primary}
      <Button
        icon={hasIcons ? primary.icon : undefined}
        disabled={primary.disabled}
        pending={primary.pending}
        onclick={primary.onclick}
      >
        {primary.label}
      </Button>
    {/if}
    {#each secondary as action (action.key ?? action.label)}
      <Button
        secondary
        icon={hasIcons ? action.icon : undefined}
        disabled={action.disabled}
        pending={action.pending}
        onclick={action.onclick}
      >
        {action.label}
      </Button>
    {/each}
  </div>
{/if}

<style>
  .action-bar {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--tmc-space-2);
    margin: var(--tmc-space-3) 0;
  }

  /* A label wider than a narrow editor wraps inside its button instead of running past it. */
  .action-bar > :global(vscode-button) {
    max-width: 100%;
  }

  .action-bar > :global(vscode-button)::part(base) {
    white-space: normal;
  }
</style>
