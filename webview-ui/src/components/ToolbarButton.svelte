<script lang="ts">
  import type { Attachment } from "svelte/attachments"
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
  const isSpinning = $derived(pending && !reducedMotion.current)

  /**
   * Spins only the icon: rotating the whole button grows its box towards its neighbours mid-turn,
   * which fails WCAG target spacing. The element exposes no part, so this reaches its shadow icon.
   */
  function spinIcon(spin: boolean): Attachment<HTMLElement> {
    return (host) => {
      const button = host as HTMLElement & { updateComplete?: Promise<unknown> }
      void Promise.resolve(button.updateComplete).then(() => {
        const iconElement = host.shadowRoot?.querySelector("vscode-icon") as
          | (Element & { spin: boolean })
          | null
        if (iconElement) {
          iconElement.spin = spin
        }
      })
    }
  }
</script>

<vscode-toolbar-button
  {...rest}
  icon={pending ? "loading" : icon}
  {@attach spinIcon(isSpinning)}
  label={name}
  title={title ?? name}
  aria-busy={pending ? "true" : rest["aria-busy"]}
  onclick={(event) => {
    if (!pending) {
      onclick?.(event)
    }
  }}>{@render children?.()}</vscode-toolbar-button
>
