<script lang="ts">
  import type { HTMLButtonAttributes } from "svelte/elements"

  import { reducedMotion } from "../utilities/a11y.svelte"

  type Props = HTMLButtonAttributes & {
    /** Codicon after the label, e.g. "arrow-right" for a way forward. */
    iconEnd?: string | undefined
    /** Codicon before the label. */
    icon?: string | undefined
    /** In the link color, for the one way out of a problem, e.g. Enroll Again. */
    isLink?: boolean | undefined
    /**
     * Sent and not yet done: a spinner in place of its icon, "(working)" in its name, and clicks
     * ignored. It stays focusable, so the keyboard user who pressed it keeps their place.
     */
    pending?: boolean | undefined
  }

  /**
   * A labeled action of less weight than a `Button`: text in the foreground color with
   * `ToolbarButton`'s hover, 22px high, for rows of secondary actions such as Show Results.
   */
  let {
    children,
    icon,
    iconEnd,
    isLink,
    pending,
    onclick,
    class: className,
    ...rest
  }: Props = $props()

  const leadingIcon = $derived(pending ? "loading" : icon)
</script>

<button
  type="button"
  {...rest}
  class={["text-button", isLink && "is-link", pending && "is-pending", className]}
  aria-disabled={pending ? "true" : rest["aria-disabled"]}
  aria-busy={pending ? "true" : rest["aria-busy"]}
  onclick={(event) => {
    if (!pending) {
      onclick?.(event)
    }
  }}
>
  {#if leadingIcon}<vscode-icon
      name={leadingIcon}
      spin={pending && !reducedMotion.current}
      aria-hidden="true"
    ></vscode-icon>{/if}{@render children?.()}{#if iconEnd}<vscode-icon
      name={iconEnd}
      aria-hidden="true"
    ></vscode-icon>{/if}{#if pending}<span class="visually-hidden">{" (working)"}</span>{/if}
</button>

<style>
  .text-button {
    display: inline-flex;
    align-items: center;
    gap: var(--tmc-space-1);
    height: 22px;
    padding: 0 6px;
    border: 1px solid transparent;
    border-radius: var(--tmc-radius);
    background: none;
    color: inherit;
    font: inherit;
    white-space: nowrap;
    cursor: pointer;
  }
  .text-button:hover {
    background: var(--tmc-toolbar-hover);
    border-color: var(--tmc-hc-active-outline);
    border-style: dashed;
  }
  .text-button:focus-visible {
    outline-offset: -1px;
  }
  .text-button vscode-icon {
    color: inherit;
  }
  .is-link {
    color: var(--tmc-link);
  }
  .is-pending {
    opacity: 0.6;
    cursor: default;
  }
</style>
