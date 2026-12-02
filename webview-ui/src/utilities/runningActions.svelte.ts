import { SvelteMap } from "svelte/reactivity"

import type {
  ActionKey,
  ExtensionToWebview,
  RunningAction,
  WebviewToExtension,
} from "../../../shared/lib"
import { announce } from "./a11y.svelte"
import { nextMessageId } from "./messageIds"
import { vscode } from "./vscode"

type RunningActionsMessage = Extract<ExtensionToWebview, { type: "runningActions" }>

/** A message that starts an action and that the host settles by its `actionId`. */
type ActionMessage = Extract<WebviewToExtension, { actionId?: number | undefined }>

let running = $state.raw<readonly RunningAction[]>([])

/** Clicks the host has not yet settled nor shown running, by `actionId`: the key each stands for. */
const sent = new SvelteMap<number, ActionKey>()

/** Keys started from this page, until they end: their starts and ends are announced. */
const startedHere = new Set<ActionKey>()
const announcedStarts = new Set<ActionKey>()

/** Takes the host's list of running actions, which replaces the last one; see `runningActions`. */
export function receiveRunningActions({ actions, finished }: RunningActionsMessage): void {
  const before = new Set(running.map(({ key }) => key))
  // What starts while a click here waits on the host is that click's doing.
  if (sent.size > 0) {
    for (const { key } of actions) {
      if (!before.has(key)) {
        startedHere.add(key)
      }
    }
  }
  running = actions
  const keys = new Set(actions.map(({ key }) => key))
  for (const [actionId, key] of sent) {
    if (keys.has(key)) {
      sent.delete(actionId)
    }
  }
  const starts = new Set<string>()
  for (const { key, label } of actions) {
    if (startedHere.has(key) && !announcedStarts.has(key)) {
      announcedStarts.add(key)
      starts.add(label)
    }
  }
  // One action holding several keys is one start.
  for (const label of starts) {
    announce(label)
  }
  for (const { key, announcement } of finished) {
    if (startedHere.has(key)) {
      announce(announcement)
    }
  }
  forgetEnded(keys)
}

/** Ends the wait for the host to take up the action sent as `actionId`; unknown ids are ignored. */
export function settleAction(actionId: number): void {
  const key = sent.get(actionId)
  sent.delete(actionId)
  if (key !== undefined) {
    forgetEnded(new Set(running.map((action) => action.key)))
  }
}

function forgetEnded(runningKeys: ReadonlySet<ActionKey>): void {
  const waiting = new Set(sent.values())
  for (const key of startedHere) {
    if (!runningKeys.has(key) && !waiting.has(key)) {
      startedHere.delete(key)
      announcedStarts.delete(key)
    }
  }
}

/**
 * What runs in the extension, as every screen shows it: a button stands for a key, and is pending
 * while that key runs, whoever started it, and from its click until the host has taken it up.
 * Screens remounted or reloaded get the list again, so they never lose an action still running.
 */
export const runningActions = {
  /** The running action holding `key`, if any. */
  get(key: ActionKey): RunningAction | undefined {
    return running.find((action) => action.key === key)
  },

  /** Whether any of `keys` runs, or was clicked here and not yet taken up by the host. */
  isPending(...keys: ActionKey[]): boolean {
    const clicked = new Set(sent.values())
    return keys.some((key) => clicked.has(key) || running.some((action) => action.key === key))
  },

  /** What the first running one of `keys` is doing, e.g. "Checking hello before submitting". */
  labelOf(...keys: ActionKey[]): string | undefined {
    return running.find((action) => keys.includes(action.key))?.label
  },

  /**
   * Sends the message `messageFor` builds, which starts action `key`, unless `key` is pending.
   * Its start and end are announced to screen readers.
   *
   * @returns Whether the message was sent.
   */
  start(key: ActionKey, messageFor: (actionId: number) => ActionMessage): boolean {
    if (runningActions.isPending(key)) {
      return false
    }
    const actionId = nextMessageId()
    sent.set(actionId, key)
    startedHere.add(key)
    if (!vscode.postMessage(messageFor(actionId))) {
      settleAction(actionId)
      return false
    }
    return true
  },

  /** Announces the start and end of `key`, which a request from this page runs. */
  watch(key: ActionKey): void {
    startedHere.add(key)
  },

  /** Asks the host to stop the action holding `key`. */
  cancel(key: ActionKey): void {
    vscode.postMessage({ type: "cancelAction", key })
  },
}

/** Forgets every running and sent action, as a fresh page knows none. For tests. */
export function resetRunningActions(): void {
  running = []
  sent.clear()
  startedHere.clear()
  announcedStarts.clear()
}
