import { Err, Ok } from "ts-results"
import { vi } from "vitest"
import * as vscode from "vscode"

import { createAuthState } from "../../api/authState"
import type Langs from "../../api/langs"
import { ConnectionError } from "../../errors"
import { Logger, LogLevel, sleep } from "../../utilities"

function harness(
  answers: boolean[] = [],
  failure: Error = new Error("check failed"),
): {
  authState: ReturnType<typeof createAuthState>
  isAuthenticated: ReturnType<typeof vi.fn>
  setLoggedIn: ReturnType<typeof vi.fn>
  loggedInContext: () => unknown[]
} {
  const remaining = [...answers]
  const isAuthenticated = vi.fn(async () => {
    const answer = remaining.shift()
    return answer === undefined ? Err(failure) : Ok(answer)
  })
  const getSession = async (): Promise<unknown> =>
    (await isAuthenticated()).map((answer) => (answer ? { kind: "mooc" } : undefined))
  const setLoggedIn = vi.fn()
  const authState = createAuthState(new Ok({ getSession } as unknown as Langs))
  authState.subscribe(setLoggedIn)

  return {
    authState,
    isAuthenticated,
    setLoggedIn,
    loggedInContext: () =>
      vi
        .mocked(vscode.commands.executeCommand)
        .mock.calls.filter((call) => call[1] === "test-my-code:LoggedIn")
        .map((call) => call[2]),
  }
}

suite("AuthState", function () {
  beforeEach(function () {
    Logger.configure(LogLevel.None)
    vi.spyOn(vscode.commands, "executeCommand").mockResolvedValue(undefined)
  })

  afterEach(function () {
    vi.restoreAllMocks()
  })

  test("records what the check answered", async function () {
    const { authState, setLoggedIn, loggedInContext } = harness([true])

    await authState.refresh()

    expect(authState.loggedIn).toBe(true)
    expect(loggedInContext()).toEqual([true])
    expect(setLoggedIn).toHaveBeenCalledExactlyOnceWith(true)
  })

  // Every reissue is a tree re-render and a `when`-clause re-evaluation for the
  // whole manifest.
  test("an unchanged status is applied once, not once per check", async function () {
    const { authState, setLoggedIn, loggedInContext } = harness([true, true])

    await authState.refresh()
    await authState.refresh()

    expect(loggedInContext()).toEqual([true])
    expect(setLoggedIn).toHaveBeenCalledExactlyOnceWith(true)
  })

  test("the login is unknown until a check answers, telling the subscribers then", async function () {
    const { authState, setLoggedIn } = harness([false])

    expect(authState.isLoginUnknown).toBe(true)
    await authState.refresh()

    expect(authState.isLoginUnknown).toBe(false)
    expect(setLoggedIn).toHaveBeenCalledOnce()
  })

  test("a first check that cannot reach MOOC.fi leaves the login unknown, and retrying", async function () {
    const { authState, setLoggedIn } = harness([], new ConnectionError("offline"))

    await authState.refresh()
    expect(authState.isLoginUnknown).toBe(true)
    expect(authState.isLoginCheckRetrying).toBe(true)
    setLoggedIn.mockClear()

    await authState.set(false)
    expect(authState.isLoginUnknown).toBe(false)
    expect(authState.isLoginCheckRetrying).toBe(false)
    expect(setLoggedIn).toHaveBeenCalledOnce()
  })

  // Nothing retries it, so "Checking your login…" would stay for good.
  test("a first check that fails otherwise ends the unknown login", async function () {
    const { authState, setLoggedIn } = harness([])

    await authState.refresh()

    expect(authState.isLoginUnknown).toBe(false)
    expect(authState.loggedIn).toBe(false)
    expect(setLoggedIn).toHaveBeenCalledOnce()
  })

  // A failed check says nothing about the session, so treating it as a logout
  // would sign the user out of the UI whenever the CLI hiccups.
  test("a failed check keeps the last answer", async function () {
    const { authState, loggedInContext } = harness([true])

    await authState.refresh()
    const checked = await authState.refresh()

    expect(checked.err).toBe(true)
    expect(authState.loggedIn).toBe(true)
    expect(loggedInContext()).toEqual([true])
  })

  test("checks requested while one runs share it", async function () {
    const { authState, isAuthenticated } = harness([true, false])

    const [first, second] = await Promise.all([authState.refresh(), authState.refresh()])

    expect(isAuthenticated).toHaveBeenCalledTimes(1)
    expect(first.val).toBe(true)
    expect(second.val).toBe(true)
  })

  test("setting the session tells the subscribers", async function () {
    const { authState, setLoggedIn, loggedInContext } = harness([true])

    await authState.refresh()
    await authState.set(false)

    expect(authState.loggedIn).toBe(false)
    expect(loggedInContext()).toEqual([true, false])
    expect(setLoggedIn.mock.calls).toEqual([[true], [false]])
  })

  test("setting a session already being set waits for the subscribers of the first", async function () {
    const { authState, setLoggedIn } = harness()
    const contextApplied = Promise.withResolvers<undefined>()
    vi.mocked(vscode.commands.executeCommand).mockReturnValueOnce(contextApplied.promise as never)

    const first = authState.set(true)
    const second = authState.set(true)
    const settledFirst = await Promise.race([second.then(() => "second"), sleep(10)])
    expect(settledFirst).toBeUndefined()
    expect(setLoggedIn).not.toHaveBeenCalled()

    contextApplied.resolve(undefined)
    await Promise.all([first, second])
    expect(setLoggedIn).toHaveBeenCalledExactlyOnceWith(true)
  })

  test("an expiry lasts through later checks until a login, telling the subscribers", async function () {
    const { authState, setLoggedIn } = harness([true, false, false, true])
    await authState.refresh()

    await authState.refresh()
    authState.markSessionExpired()
    authState.markSessionExpired()
    expect(authState.isSessionExpired).toBe(true)
    await authState.refresh()
    expect(authState.isSessionExpired).toBe(true)
    // The refused credentials the CLI keeps are no new session.
    await authState.refresh()
    expect(authState.isSessionExpired).toBe(true)
    await authState.set(true)

    expect(authState.isSessionExpired).toBe(false)
    expect(setLoggedIn.mock.calls).toEqual([[true], [false], [false], [true], [true]])
  })
})
