<script lang="ts">
  import type { Snippet } from "svelte"

  interface Props {
    /** Shown in VS Code's uppercase section-header style; read in its written case. */
    title: string
    /** Small controls at the header's right end, e.g. a `Checkbox` filter or a `ToolbarButton`. */
    actions?: Snippet | undefined
    /** The heading's id, for moving focus to the section when an action reveals it. */
    headingId?: string | undefined
    /** Whether the content shows; set with `ontoggle` to make the heading a button that does. */
    isExpanded?: boolean | undefined
    ontoggle?: (() => void) | undefined
    children: Snippet
  }

  /** A titled part of a panel, spaced and headed the same way on every screen. */
  const generatedId = $props.id()
  let { title, actions, headingId = generatedId, isExpanded, ontoggle, children }: Props = $props()
</script>

<section class="section" aria-labelledby={headingId}>
  <div class="header">
    <h2 id={headingId} tabindex="-1">
      {#if ontoggle}
        <button type="button" class="toggle" aria-expanded={isExpanded} onclick={ontoggle}>
          <vscode-icon name={isExpanded ? "chevron-down" : "chevron-right"}></vscode-icon>
          {title}
        </button>
      {:else}
        {title}
      {/if}
    </h2>
    {#if actions}<div class="actions">{@render actions()}</div>{/if}
  </div>
  {#if !ontoggle || isExpanded}
    {@render children()}
  {/if}
</section>

<style>
  .section {
    margin-top: var(--tmc-space-6);
  }
  /* Narrow, the actions wrap under the heading instead of running into it. */
  .header {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--tmc-space-2);
    padding-bottom: var(--tmc-space-1);
    margin-bottom: var(--tmc-space-2);
    border-bottom: 1px solid var(--tmc-section-header-border);
  }
  h2 {
    flex: 1 0 auto;
    margin: 0;
  }
  .toggle {
    display: flex;
    align-items: center;
    gap: var(--tmc-space-1);
    padding: 0;
    border: none;
    background: none;
    color: inherit;
    font: inherit;
    letter-spacing: inherit;
    text-transform: inherit;
    cursor: pointer;
  }
  .toggle:focus-visible {
    outline-offset: 2px;
  }
</style>
