import { onDestroy } from "svelte"
import { SvelteMap } from "svelte/reactivity"

import { nextMessageId } from "./script"

/**
 * How long a button shows its action as working when the host has gone quiet without saying it
 * ended, as after a crash; the host settles every action it receives.
 */
export const PENDING_ACTION_TIMEOUT_MS = 60_000

/** The actions a screen sent the host and is waiting on, one per subject such as an exercise. */
export interface PendingActions<K, A> {
  /** Marks `action` on `subject` as working until settled, and returns the id to send it with. */
  start: (subject: K, action: A) => number
  /** Ends the action sent as `actionId`; an unknown id is ignored. */
  settle: (actionId: number) => void
  /** Restarts every action's timeout: the host is still there and may yet settle them. */
  keepAlive: () => void
  /** Ends whatever action is working on `subject`. */
  clear: (subject: K) => void
  /** The action working on `subject`, if any. */
  get: (subject: K) => A | undefined
  /** Whether an action is working on `subject`. */
  has: (subject: K) => boolean
  /** Each subject with the action working on it. */
  entries: () => [K, A][]
}

/** Starts tracking a screen's {@link PendingActions}; call during component initialization. */
export function trackPendingActions<K, A>(): PendingActions<K, A> {
  interface Entry {
    actionId: number
    action: A
    timeout: ReturnType<typeof setTimeout>
  }
  const pending = new SvelteMap<K, Entry>()
  const subjectsById = new Map<number, K>()

  const clear = (subject: K): void => {
    const entry = pending.get(subject)
    if (entry) {
      clearTimeout(entry.timeout)
      subjectsById.delete(entry.actionId)
      pending.delete(subject)
    }
  }
  const settle = (actionId: number): void => {
    const subject = subjectsById.get(actionId)
    if (subject !== undefined) {
      clear(subject)
    }
  }
  const timeoutFor = (actionId: number): ReturnType<typeof setTimeout> =>
    setTimeout(() => settle(actionId), PENDING_ACTION_TIMEOUT_MS)

  onDestroy(() => pending.forEach((entry) => clearTimeout(entry.timeout)))

  return {
    start(subject, action) {
      clear(subject)
      const actionId = nextMessageId()
      subjectsById.set(actionId, subject)
      pending.set(subject, { actionId, action, timeout: timeoutFor(actionId) })
      return actionId
    },
    settle,
    keepAlive() {
      for (const entry of pending.values()) {
        clearTimeout(entry.timeout)
        entry.timeout = timeoutFor(entry.actionId)
      }
    },
    clear,
    get(subject) {
      return pending.get(subject)?.action
    },
    has(subject) {
      return pending.has(subject)
    },
    entries() {
      return [...pending].map(([subject, entry]) => [subject, entry.action])
    },
  }
}
