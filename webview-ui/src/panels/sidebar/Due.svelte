<script lang="ts">
  import type { SidebarDue } from "../../../../shared/lib"

  interface Props {
    due: SidebarDue
  }

  /** A deadline as the host worded it, in the warning color within a day of it. */
  let { due }: Props = $props()
</script>

<time datetime={due.at} class={["due", due.tone === "warning" && "is-soon"]}>{due.text}</time>

<style>
  .is-soon {
    color: var(--tmc-due-warning);
  }
</style>
