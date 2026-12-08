import type { SidebarState } from "../../../shared/lib"
import type { ActionContext } from "../../actions/types"
import { MOOC_BACKEND_URL } from "../../config/constants"

const LINKS = {
  createAccount: `${MOOC_BACKEND_URL}/signup`,
  installationGuide: "https://www.mooc.fi/en/installation/vscode",
}

/**
 * Everything the sidebar shows, read afresh from the host's state.
 *
 * @param actionContext `undefined` until activation has built one.
 */
export function buildSidebarState(actionContext: ActionContext | undefined): SidebarState {
  if (!actionContext) {
    return { screen: "starting" }
  }
  if (actionContext.startup.kind === "degraded") {
    return { screen: "degraded" }
  }
  const { authState } = actionContext
  if (!authState.loggedIn) {
    return { screen: "loggedOut", isCheckingLogin: authState.isLoginUnknown, links: LINKS }
  }
  const account = authState.session?.kind === "mooc" ? authState.session.account : undefined
  return {
    screen: "noCourse",
    account: { name: account?.name ?? null, email: account?.email ?? null },
    links: LINKS,
  }
}
