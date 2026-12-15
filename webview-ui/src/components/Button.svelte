<script lang="ts">
  import type { SvelteHTMLElements } from "svelte/elements"

  import { reducedMotion } from "../utilities/a11y.svelte"

  type Props = SvelteHTMLElements["vscode-button"] & {
    /**
     * Sent and not yet done: a spinner in place of its icon, "(working)" in its name, and clicks
     * ignored. It stays focusable, so the keyboard user who pressed it keeps their place.
     */
    pending?: boolean | undefined
  }

  /**
   * A `vscode-button` whose props, events and attachments pass straight through. Use it rather
   * than the bare element: it needs no a11y ignores at call sites, and Space activates it without
   * also scrolling the page. For icon-only close/dismiss controls use `ToolbarButton`.
   */
  let { children, onkeydown, onclick, pending, ...rest }: Props = $props()

  const handleKeydown: typeof onkeydown = (event) => {
    // The element dispatches its own click on Space but leaves the default page scroll in place.
    if (event.key === " ") {
      event.preventDefault()
    }
    onkeydown?.(event)
  }
</script>

<!-- `icon-spin` is an attribute, not a property: present at all, even as "false", it spins.
  `icon` must be "", not undefined, to drop the icon: anything else keeps an empty icon slot. -->
<vscode-button
  {...rest}
  class={[rest.class, pending && "is-pending"]}
  icon={pending ? "loading" : (rest.icon ?? "")}
  icon-spin={pending ? (reducedMotion.current ? undefined : true) : rest["icon-spin"]}
  aria-disabled={pending ? "true" : rest["aria-disabled"]}
  aria-busy={pending ? "true" : rest["aria-busy"]}
  onclick={(event) => {
    if (!pending) {
      onclick?.(event)
    }
  }}
  onkeydown={handleKeydown}
  >{@render children?.()}{#if pending}<span class="visually-hidden">
      (working)</span
    >{/if}</vscode-button
>

<style>
  /* As VS Code draws a disabled button, which a pending one would be but for keeping focus. */
  .is-pending {
    opacity: 0.4;
    cursor: default;
  }
</style>
