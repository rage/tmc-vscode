<script lang="ts">
  import { untrack } from "svelte"

  import type { SidebarPanel, SidebarState } from "../../../shared/lib"
  import { addMessageListener } from "../utilities/script"

  interface Props {
    panel: SidebarPanel
    initialState: SidebarState | undefined
  }

  const { panel, initialState }: Props = $props()

  // Both seed the screen once; App remounts it for a new panel, and later states arrive as messages.
  let sidebarState = $state.raw<SidebarState | undefined>(untrack(() => initialState))
  addMessageListener(
    untrack(() => panel),
    (message) => {
      if (message.type === "sidebarState") {
        sidebarState = message.state
      }
    },
  )
</script>

<pre>{JSON.stringify(sidebarState, null, 2)}</pre>
