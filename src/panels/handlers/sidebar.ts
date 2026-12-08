import { Logger } from "../../utilities"
import type { HandlerMap } from "../router"

/** The Sidebar's messages. */
export const sidebarHandlers = {
  sidebarAction: {
    requiresReady: true,
    handle(message): void {
      Logger.warn(`Sidebar action "${message.action.kind}" is not handled yet`)
    },
  },
} satisfies Partial<HandlerMap>
