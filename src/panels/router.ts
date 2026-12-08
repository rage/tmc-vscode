import type { Result } from "ts-results"
import { z } from "zod"

import type {
  ExtensionToWebview,
  ReplyOutcome,
  ReplyValue,
  Panel,
  RequestMessage,
  RequestType,
  WebviewToExtension,
} from "../../shared/lib"
import { toError, WebviewToExtensionSchema } from "../../shared/lib"
import type { ActionContext, ReadyActionContext } from "../actions/types"
import { isReady } from "../actions/types"
import { reportFailureIn } from "../api/withOperation"
import { InitializationError } from "../errors"
import { Logger } from "../utilities"
import type { FailureScreen } from "./screenFailures"
import { screenFailureSink } from "./screenFailures"
import { toWebviewError } from "./webviewError"

/** A message addressed to one panel; `setPanel` and `runningActions` are the transport's own. */
export type PanelMessage = Exclude<ExtensionToWebview, { type: "setPanel" | "runningActions" }>

/** One webview's side of the panel manager, as the message handlers see it. */
export interface PanelHost {
  /** Tells the main webview from the side one, in log lines. */
  readonly name: string
  /** The screen this webview shows, if any. */
  readonly route: Panel | undefined
  /** Whether the student can see this webview now. */
  readonly isVisible: boolean
  /** Where the CLI is installed, for the screens that point the student to it. */
  readonly cliFolder: string
  /** Sends `message` to this webview alone, kept for a reload if it targets `route`. */
  post: (message: PanelMessage) => void
  closeSidePanel: () => void
  /** Shows `route`, focused, in the other webview. */
  showBeside: (route: Panel) => void
}

/** What a message handler acts through. */
export interface HandlerContext<C extends ActionContext = ActionContext> {
  host: PanelHost
  actionContext: C
}

/** The type of a webview-to-host message. */
export type MessageType = WebviewToExtension["type"]

type MessageOf<K extends MessageType> = Extract<WebviewToExtension, { type: K }>

/** A request handler resolves to its reply; any other handler to nothing. */
type HandlerOutcome<K extends MessageType> = K extends RequestType
  ? Result<ReplyValue<K>, unknown>
  : void

type Handle<K extends MessageType, C extends ActionContext> = (
  message: MessageOf<K>,
  context: HandlerContext<C>,
) => Promise<HandlerOutcome<K>> | HandlerOutcome<K>

/**
 * Handles one webview message type.
 *
 * A `requiresReady` handler runs only after a successful activation, and gets the narrowed
 * context; otherwise {@link dispatch} answers for it.
 */
export type Handler<K extends MessageType> =
  | { requiresReady: true; handle: Handle<K, ReadyActionContext> }
  | { requiresReady: false; handle: Handle<K, ActionContext> }

/** One handler per message type, so a message type without one does not compile. */
export type HandlerMap = { [K in MessageType]: Handler<K> }

/**
 * Validates one message from a webview and runs its handler.
 *
 * Every request gets exactly one reply: a not-ready, failed or thrown one says why, since its
 * panel is waiting to show it. A fire-and-forget message that cannot run or throws is shown on
 * the screen that sent it when that lists failures, and otherwise notified, as nothing on screen
 * would say so. Never rejects: the webview host discards whatever a listener rejects with.
 */
export async function dispatch(
  handlers: HandlerMap,
  untrustedMessage: unknown,
  context: HandlerContext,
): Promise<void> {
  const validationResult = WebviewToExtensionSchema.safeParse(untrustedMessage)
  if (!validationResult.success) {
    Logger.error("Ignoring invalid message from webview:", z.prettifyError(validationResult.error))
    return
  }
  // zod strips unknown fields, so the original message is used instead of the parse result
  const message = untrustedMessage as WebviewToExtension
  const request = "requestId" in message ? message : undefined
  const { actionContext, host } = context
  const handler = handlers[message.type] as Handler<MessageType>
  const fail = (headline: string, error: Error): void => {
    if (request) {
      Logger.error(headline, error)
      reply(host, request, { ok: false, error: toWebviewError(error) })
      return
    }
    const screen = failureScreenOf(host.route)
    if (screen) {
      reportFailureIn(actionContext.dialog, screenFailureSink(host, screen), headline, error)
    } else {
      void actionContext.dialog.reportError(headline, error)
    }
  }
  const tracked = trackedActionOf(message)
  try {
    if (handler.requiresReady && !isReady(actionContext)) {
      fail(
        "This action is unavailable.",
        new InitializationError("The extension did not initialize properly"),
      )
      return
    }
    const outcome = await (handler.handle as Handle<MessageType, ActionContext>)(message, context)
    if (request) {
      const result = outcome as Result<unknown, unknown>
      reply(
        host,
        request,
        result.ok
          ? { ok: true, value: result.val }
          : { ok: false, error: toWebviewError(result.val) },
      )
    }
  } catch (error) {
    Logger.error(`Failed to handle "${message.type}" from the webview`, error)
    fail("Something went wrong while handling that action.", toError(error))
  } finally {
    // Ends the button's wait on the host; what the message started shows in `runningActions`.
    if (tracked) {
      host.post({ type: "actionSettled", ...tracked })
    }
  }
}

/** The panel waiting for `message` to settle, and the id it waits under; none for most messages. */
function trackedActionOf(
  message: WebviewToExtension,
): Pick<Extract<PanelMessage, { type: "actionSettled" }>, "target" | "actionId"> | undefined {
  if (
    message.type === "courseAction" ||
    message.type === "courseExerciseAction" ||
    message.type === "exerciseAction" ||
    message.type === "installLanguageExtension" ||
    message.type === "sidebarAction" ||
    (message.type === "runCommand" && message.actionId !== undefined)
  ) {
    const { sourcePanel, actionId } = message
    if (sourcePanel && actionId !== undefined) {
      return { target: { id: sourcePanel.id, type: sourcePanel.type }, actionId }
    }
  }
  return undefined
}

/** `route`, if it is a screen that lists the failures of what it started. */
function failureScreenOf(route: Panel | undefined): FailureScreen | undefined {
  return route?.type === "CourseDetails" || route?.type === "ExerciseSubmission"
    ? { id: route.id, type: route.type }
    : undefined
}

function reply(
  host: PanelHost,
  request: RequestMessage,
  outcome: ReplyOutcome<RequestType> | { ok: true; value: unknown },
): void {
  host.post({
    type: "reply",
    target: { id: request.sourcePanel.id, type: request.sourcePanel.type },
    requestId: request.requestId,
    outcome,
  })
}
