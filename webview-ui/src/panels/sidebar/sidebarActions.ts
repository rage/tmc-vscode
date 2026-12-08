import type { SidebarAction, SidebarPanel } from "../../../../shared/lib"
import { sidebarActionKey } from "../../../../shared/lib"
import { runningActions } from "../../utilities/runningActions.svelte"

/** Sends `action` from `panel` as one the host settles, unless its key is pending already. */
export function sendSidebarAction(panel: SidebarPanel, action: SidebarAction): void {
  const sourcePanel = { id: panel.id, type: panel.type }
  runningActions.start(sidebarActionKey(action), (actionId) => ({
    type: "sidebarAction",
    sourcePanel,
    actionId,
    action,
  }))
}

/** Whether `action`'s button is to show as pending. */
export function isSidebarActionPending(action: SidebarAction): boolean {
  return runningActions.isPending(sidebarActionKey(action))
}
