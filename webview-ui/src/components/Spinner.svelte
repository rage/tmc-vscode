<script lang="ts">
  import { onMount } from "svelte"

  import { announce } from "../utilities/a11y.svelte"

  interface Props {
    /** What is being waited for, e.g. "Loading courses". */
    label: string
    /** Whether `label` is announced when the spinner appears; off where something else says it. */
    isAnnounced?: boolean
  }

  let { label, isAnnounced = true }: Props = $props()

  onMount(() => {
    if (isAnnounced) {
      announce(label)
    }
  })
</script>

<!--
  `vscode-progress-ring` defaults to an assertive `role="alert"` labelled "Loading", which
  interrupts speech on every mount and nests inside surrounding live regions.
-->
<span class="spinner">
  <vscode-progress-ring role="presentation" aria-hidden="true"></vscode-progress-ring>
  <span>{label}</span>
</span>

<style>
  .spinner {
    display: inline-flex;
    align-items: center;
    gap: var(--tmc-space-2);
  }
  vscode-progress-ring {
    width: 16px;
    height: 16px;
  }
</style>
