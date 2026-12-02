// Random start: a reloaded page must not reuse the id of a request or action the host is still
// working on for the page it replaced.
let nextId = Math.floor(Math.random() * 2 ** 30) + 1

/** A fresh id for a message whose reply or settlement the page waits on. */
export function nextMessageId(): number {
  return nextId++
}
