import type { HandlerMap } from "../router"
import { addCourseHandlers } from "./addCourse"
import { exerciseHandlers } from "./exercise"
import { loginHandlers } from "./login"
import { miscHandlers } from "./misc"
import { sidebarHandlers } from "./sidebar"
import { submissionSizeHandlers } from "./submissionSize"

/** Every webview message's handler, except `ready`, which belongs to the webview's transport. */
export const messageHandlers: Omit<HandlerMap, "ready"> = {
  ...addCourseHandlers,
  ...exerciseHandlers,
  ...loginHandlers,
  ...miscHandlers,
  ...sidebarHandlers,
  ...submissionSizeHandlers,
}
