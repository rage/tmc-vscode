import { ActionKeys } from "../../shared/lib"
import * as actions from "../actions"
import type { ReadyActionContext } from "../actions/types"
import { runAction } from "../ui/actionRegistry"

/**
 * Logs out, without asking: logging in again is one click. A call made while a logout runs
 * joins that one instead of starting another.
 */
export async function logout(actionContext: ReadyActionContext): Promise<void> {
  const { dialog } = actionContext
  await runAction(
    dialog,
    {
      key: ActionKeys.global("logout"),
      label: "Logging out",
      feedback: { kind: "notification" },
      whenRunning: "join",
      doneLabel: "Logged out",
      failure: { failure: "Could not log out." },
    },
    async () => {
      const result = await actions.logout(actionContext)
      if (result.ok) {
        dialog.statusMessage("Logged out.")
      }
      return result
    },
  )
}
