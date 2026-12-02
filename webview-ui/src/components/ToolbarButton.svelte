<script lang="ts">
  import type { SvelteHTMLElements } from "svelte/elements"

  import { reducedMotion } from "../utilities/a11y.svelte"

  type Props = SvelteHTMLElements["vscode-toolbar-button"] & {
    /** Codicon name, e.g. "close" or "copy". */
    icon: string
    /** The button's only accessible name, also shown as its tooltip; say what it acts on. */
    label: string
    /**
     * Sent and not yet done: a spinning icon, `pendingLabel` as its name, and clicks ignored.
     * It stays focusable, so the keyboard user who pressed it keeps their place.
     */
    pending?: boolean | undefined
    /** The name while `pending`, e.g. "Refreshing…"; `label` when absent. */
    pendingLabel?: string | undefined
  }

  /**
   * A compact icon button (`vscode-toolbar-button`) for close, dismiss, copy and other secondary
   * actions beside a heading or notice, as VS Code draws them. For a labelled action use `Button`.
   */
  let {
    label,
    title,
    icon,
    pending = false,
    pendingLabel,
    onclick,
    children,
    ...rest
  }: Props = $props()

  const name = $derived(pending ? (pendingLabel ?? label) : label)
</script>

<vscode-toolbar-button
  {...rest}
  class={[rest.class, pending && !reducedMotion.current && "is-spinning"]}
  icon={pending ? "loading" : icon}
  label={name}
  title={title ?? name}
  aria-busy={pending ? "true" : rest["aria-busy"]}
  onclick={(event) => {
    if (!pending) {
      onclick?.(event)
    }
  }}>{@render children?.()}</vscode-toolbar-button
>

<style>
  .is-spinning {
    animation: tmc-toolbar-spin 1.5s linear infinite;
  }
  @keyframes tmc-toolbar-spin {
    to {
      transform: rotate(360deg);
    }
  }
</style>
