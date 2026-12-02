<script lang="ts">
  import type { SvelteHTMLElements } from "svelte/elements"

  import { reducedMotion } from "../utilities/a11y.svelte"

  type Props = SvelteHTMLElements["vscode-button"] & {
    /** Sent and not yet done: disabled, with a spinner in place of its icon. */
    pending?: boolean | undefined
  }

  /**
   * A `vscode-button` whose props, events and attachments pass straight through. Use it rather
   * than the bare element: it needs no a11y ignores at call sites, and Space activates it without
   * also scrolling the page. For icon-only close/dismiss controls use `ToolbarButton`.
   */
  let { children, onkeydown, pending, ...rest }: Props = $props()

  const handleKeydown: typeof onkeydown = (event) => {
    // The element dispatches its own click on Space but leaves the default page scroll in place.
    if (event.key === " ") {
      event.preventDefault()
    }
    onkeydown?.(event)
  }
</script>

<!-- `icon-spin` is an attribute, not a property: present at all, even as "false", it spins. -->
<vscode-button
  {...rest}
  icon={pending ? "loading" : rest.icon}
  icon-spin={pending ? (reducedMotion.current ? undefined : true) : rest["icon-spin"]}
  disabled={pending || rest.disabled}
  aria-busy={pending ? "true" : rest["aria-busy"]}
  onkeydown={handleKeydown}>{@render children?.()}</vscode-button
>
