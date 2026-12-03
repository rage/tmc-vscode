import type { RunningAction } from "../../../shared/lib"
import { dispatchToWebview, postedMessages } from "../test/setup"
import { mountAnnouncer } from "./a11y.svelte"
import { runningActions } from "./runningActions.svelte"
import "./script"

function running(...actions: RunningAction[]): void {
  dispatchToWebview({ type: "runningActions", actions, finished: [] })
}

const SUBMITTING: RunningAction = {
  key: "exercise/mooc:1",
  label: "Checking loops before submitting",
  operation: "submitting",
  isCancellable: false,
}

/** Clicks a button standing for `key`, as a screen does; returns the id it was sent with. */
function click(key: string): number {
  let sentId = -1
  runningActions.start(key, (actionId) => {
    sentId = actionId
    return {
      type: "exerciseAction",
      sourcePanel: { id: 1, type: "ExerciseSubmission" },
      actionId,
      action: "submit",
    }
  })
  return sentId
}

suite("runningActions", () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  test("is pending while the host says a key runs, whoever started it", () => {
    expect(runningActions.isPending(SUBMITTING.key)).toBe(false)

    running(SUBMITTING)

    expect(runningActions.isPending(SUBMITTING.key)).toBe(true)
    expect(runningActions.labelOf("other", SUBMITTING.key)).toBe(SUBMITTING.label)
    running()
    expect(runningActions.isPending(SUBMITTING.key)).toBe(false)
  })

  test("is pending from a click until the host settles it, when the key never shows", () => {
    const actionId = click("logout")

    expect(runningActions.isPending("logout")).toBe(true)
    dispatchToWebview({
      type: "actionSettled",
      target: { id: 1, type: "ExerciseSubmission" },
      actionId,
    })
    expect(runningActions.isPending("logout")).toBe(false)
  })

  test("follows the host once it shows the clicked key running, and its end", () => {
    click(SUBMITTING.key)
    running(SUBMITTING)
    running()

    expect(runningActions.isPending(SUBMITTING.key)).toBe(false)
  })

  test("sends nothing for a key already pending", () => {
    running(SUBMITTING)

    click(SUBMITTING.key)

    expect(postedMessages).not.toHaveBeenCalled()
  })

  test("announces the start and the good end of an action started here, and no other", () => {
    running({ key: "refresh", label: "Refreshing courses", isCancellable: false })
    click(SUBMITTING.key)
    running(SUBMITTING, { key: "refresh", label: "Refreshing courses", isCancellable: false })
    vi.runAllTimers()
    expect(mountAnnouncer()).toHaveTextContent("Checking loops before submitting")

    dispatchToWebview({
      type: "runningActions",
      actions: [],
      finished: [
        { key: SUBMITTING.key, announcement: "Submitted" },
        { key: "refresh", announcement: "Courses refreshed" },
      ],
    })
    vi.runAllTimers()
    expect(mountAnnouncer()).toHaveTextContent("Submitted")
  })

  test("asks the host to cancel a key", () => {
    runningActions.cancel("download/x")

    expect(postedMessages).toHaveBeenCalledWith({ type: "cancelAction", key: "download/x" })
  })
})
