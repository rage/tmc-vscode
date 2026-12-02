import { Err, Ok } from "ts-results"
import { vi } from "vitest"

import { ActionKeys } from "../../../shared/lib"
import type Dialog from "../../api/dialog"
import { BottleneckError, ConnectionTimeoutError } from "../../errors"
import type { ActionSpec } from "../../ui/actionRegistry"
import { ActionRegistry, exerciseOperation, runAction } from "../../ui/actionRegistry"
import { idOfTmcExercise } from "../fixtures/identifiers"
import { createDialogMock } from "../mocks/dialog"

const exercise = idOfTmcExercise(101)
const other = idOfTmcExercise(102)

function spec(overrides: Partial<ActionSpec> & Pick<ActionSpec, "key">): ActionSpec {
  return {
    label: overrides.key,
    feedback: { kind: "statusBar" },
    whenRunning: "reject",
    ...overrides,
  }
}

suite("ActionRegistry", function () {
  let registry: ActionRegistry

  beforeEach(function () {
    registry = new ActionRegistry()
  })

  /** Starts `started` in `registry`, running until the returned `finish`. */
  function hold(started: ActionSpec): { finish: () => Promise<void> } {
    const done = Promise.withResolvers<void>()
    const outcome = registry.start(started, async () => {
      await done.promise
      return Ok.EMPTY
    })
    return {
      finish: async () => {
        done.resolve()
        await outcome
      },
    }
  }

  test("marks an action running before its body awaits anything, and not after", async function () {
    let isRunningInBody = false
    const outcome = registry.start(spec({ key: "a" }), async () => {
      isRunningInBody = registry.isRunning("a")
      return Ok(1)
    })

    expect(registry.isRunning("a")).toBe(true)
    expect(await outcome).toEqual(Ok(1))
    expect(isRunningInBody).toBe(true)
    expect(registry.isRunning("a")).toBe(false)
  })

  test("refuses an exercise operation beside another, naming the running one", async function () {
    const testing = hold(exerciseOperation(exercise, "testing", "Testing", { kind: "statusBar" }))
    const body = vi.fn(async () => Ok.EMPTY)

    const refused = await registry.start(
      exerciseOperation(exercise, "submitting", "Submitting", { kind: "statusBar" }),
      body,
    )

    expect(body).not.toHaveBeenCalled()
    expect(refused).toMatchObject({
      err: true,
      val: new BottleneckError("Tests are already running for this exercise."),
    })
    await testing.finish()
  })

  test("lets operations on other exercises run alongside", async function () {
    const testing = hold(exerciseOperation(exercise, "testing", "Testing", { kind: "statusBar" }))

    const submitted = await registry.start(
      exerciseOperation(other, "submitting", "Submitting", { kind: "statusBar" }),
      async () => Ok.EMPTY,
    )

    expect(submitted.ok).toBe(true)
    await testing.finish()
  })

  test("holds several keys all or none, and releases them one at a time", async function () {
    const first = ActionKeys.exercise(exercise)
    const second = ActionKeys.exercise(other)
    const blocker = hold(spec({ key: first }))

    const refused = await registry.start(spec({ key: "download", holds: [second, first] }), () =>
      Promise.resolve(Ok.EMPTY),
    )
    expect(refused.err).toBe(true)
    expect(registry.isRunning(second)).toBe(false)
    await blocker.finish()

    const done = Promise.withResolvers<void>()
    const download = registry.start(
      spec({ key: "download", holds: [first, second], operation: "downloading" }),
      async (run) => {
        run.release(first)
        await done.promise
        return Ok.EMPTY
      },
    )
    expect(registry.operationOn(exercise)).toBeUndefined()
    expect(registry.operationOn(other)).toBe("downloading")
    done.resolve()
    await download
  })

  test("joins a running action of the same key, sharing its outcome", async function () {
    const done = Promise.withResolvers<void>()
    const body = vi.fn(async () => {
      await done.promise
      return Ok("first")
    })
    const first = registry.startOrJoin(spec({ key: "a", whenRunning: "join" }), body)
    const second = registry.startOrJoin(spec({ key: "a", whenRunning: "join" }), body)
    done.resolve()

    expect(second.isJoined).toBe(true)
    expect(await second.outcome).toEqual(await first.outcome)
    expect(body).toHaveBeenCalledOnce()
    expect(registry.running).toHaveLength(0)
  })

  test("queues behind a conflicting action, labelled as waiting, then runs", async function () {
    const blocker = hold(spec({ key: "refresh/background" }))
    const body = vi.fn(async () => Ok.EMPTY)

    const queued = registry.start(
      spec({
        key: "refresh",
        label: "Fetching",
        whenRunning: "join",
        conflictsWith: (key) => key.startsWith("refresh"),
        waitingLabel: () => "Fetching once the running refresh ends",
      }),
      body,
    )

    expect(body).not.toHaveBeenCalled()
    expect(registry.running.map(({ label, isWaiting }) => [label, isWaiting])).toEqual([
      ["refresh/background", false],
      ["Fetching once the running refresh ends", true],
    ])
    await blocker.finish()
    await queued
    expect(body).toHaveBeenCalledOnce()
  })

  test("a second queued start of one key joins the one waiting, not the one running", async function () {
    const body = vi.fn(async () => Ok.EMPTY)
    const running = hold(spec({ key: "a", whenRunning: "queue" }))

    const firstQueued = registry.startOrJoin(spec({ key: "a", whenRunning: "queue" }), body)
    const secondQueued = registry.startOrJoin(spec({ key: "a", whenRunning: "queue" }), body)
    await running.finish()
    await firstQueued.outcome

    expect(firstQueued.isJoined).toBe(false)
    expect(secondQueued.isJoined).toBe(true)
    expect(body).toHaveBeenCalledOnce()
  })

  test("a queued action cancelled while waiting never runs", async function () {
    const blocker = hold(spec({ key: "a" }))
    const body = vi.fn(async () => Ok.EMPTY)
    const queued = registry.start(
      spec({
        key: "b",
        whenRunning: "queue",
        isCancellable: true,
        conflictsWith: (key) => key === "a",
      }),
      body,
    )

    registry.cancel("b")

    expect((await queued).err).toBe(true)
    expect(body).not.toHaveBeenCalled()
    await blocker.finish()
  })

  test("cancels only a cancellable action, through its signal", async function () {
    const signals: AbortSignal[] = []
    const started = (key: string, isCancellable: boolean): Promise<unknown> =>
      registry.start(spec({ key, isCancellable }), async (run) => {
        signals.push(run.signal)
        await new Promise((resolve) => {
          run.signal.addEventListener("abort", resolve)
        })
        return Ok.EMPTY
      })
    const cancellable = started("a", true)
    void started("b", false)

    registry.cancel("a")
    registry.cancel("b")
    await cancellable

    expect(signals.map((signal) => signal.aborted)).toEqual([true, false])
  })

  test("is asking while a question waits, and relabels and reports", async function () {
    const question = Promise.withResolvers<string>()
    const outcome = registry.start(spec({ key: "a" }), async (run) => {
      run.relabel("Asking")
      run.report(0.5)
      return Ok(await run.ask(question.promise))
    })

    expect(registry.running[0]).toMatchObject({ label: "Asking", fraction: 0.5, isAsking: true })
    question.resolve("yes")
    expect(await outcome).toEqual(Ok("yes"))
  })

  test("waits inside an action until other actions of some keys end", async function () {
    const download = hold(spec({ key: "download/1" }))
    const opened = registry.start(spec({ key: "open", label: "Opening" }), async (run) =>
      Ok(
        await registry.waitUntilIdle(
          run,
          (key) => key.startsWith("download/"),
          (blockers) => `Opening once ${blockers.length} finish`,
        ),
      ),
    )
    await Promise.resolve()

    expect(registry.holder("open")?.label).toBe("Opening once 1 finish")
    await download.finish()
    expect(await opened).toEqual(Ok(true))
  })

  test("a throwing body ends its action as an Err", async function () {
    const outcome = await registry.start(spec({ key: "a" }), async () => {
      throw new Error("boom")
    })

    expect(outcome).toMatchObject({ err: true, val: new Error("boom") })
    expect(registry.isRunning("a")).toBe(false)
  })

  test("snapshots one row per key held, and announces a good end", async function () {
    const finished = vi.fn()
    registry.onDidFinish(finished)
    const done = Promise.withResolvers<void>()
    const outcome = registry.start(
      spec({ key: "download", holds: ["exercise/x"], operation: "downloading", doneLabel: "Done" }),
      async () => {
        await done.promise
        return Ok.EMPTY
      },
    )

    expect(registry.snapshot()).toEqual([
      { key: "download", label: "download", operation: "downloading", isCancellable: false },
      { key: "exercise/x", label: "download", operation: "downloading", isCancellable: false },
    ])
    done.resolve()
    await outcome
    expect(finished).toHaveBeenCalledExactlyOnceWith({ key: "download", announcement: "Done" })
  })
})

suite("runAction", function () {
  test("reports a failure once, however many callers joined it", async function () {
    const registry = new ActionRegistry()
    const [dialog] = createDialogMock()
    const done = Promise.withResolvers<void>()
    const run = (): Promise<unknown> =>
      runAction(
        dialog as unknown as Dialog,
        { ...spec({ key: "a", whenRunning: "join" }), failure: { failure: "Failed to a." } },
        async () => {
          await done.promise
          return Err(new Error("no"))
        },
        registry,
      )
    const first = run()
    const second = run()
    done.resolve()
    await Promise.all([first, second])

    expect(vi.mocked(dialog.reportError)).toHaveBeenCalledOnce()
  })

  test("offers a retryable action that timed out waiting on the server again, and runs it again", async function () {
    const registry = new ActionRegistry()
    const [dialog] = createDialogMock()
    const timedOut = new ConnectionTimeoutError("did not finish within 120 s")
    const body = vi.fn().mockResolvedValueOnce(Err(timedOut)).mockResolvedValueOnce(Ok("done"))
    const failure = { failure: "Failed to a." }

    await runAction(
      dialog as unknown as Dialog,
      { ...spec({ key: "a" }), failure, isRetryable: true },
      body,
      registry,
    )
    const [headline, error, tryAgain] = vi.mocked(dialog.reportError).mock.calls[0] ?? []
    expect([headline, error, tryAgain?.[0]]).toEqual(["Failed to a.", timedOut, "Try Again"])

    tryAgain?.[1]()
    await vi.waitFor(() => expect(registry.isRunning("a")).toBe(false))
    expect(body).toHaveBeenCalledTimes(2)
    expect(dialog.reportError).toHaveBeenCalledOnce()
  })

  test("offers no Try Again for a failure other than a timeout, or an action not retryable", async function () {
    const registry = new ActionRegistry()
    const [dialog] = createDialogMock()
    const failure = { failure: "Failed to a." }
    const timedOut = new ConnectionTimeoutError("did not finish within 120 s")

    await runAction(
      dialog as unknown as Dialog,
      { ...spec({ key: "a" }), failure, isRetryable: true },
      async () => Err(new Error("no")),
      registry,
    )
    await runAction(
      dialog as unknown as Dialog,
      { ...spec({ key: "b" }), failure },
      async () => Err(timedOut),
      registry,
    )

    expect(vi.mocked(dialog.reportError).mock.calls.map((call) => call.length)).toEqual([2, 2])
  })
})
