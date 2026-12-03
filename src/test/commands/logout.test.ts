import { Err, Ok } from "ts-results"
import { vi } from "vitest"

import * as actions from "../../actions"
import type { ReadyActionContext } from "../../actions/types"
import { logout } from "../../commands/logout"
import { actionRegistry } from "../../ui/actionRegistry"
import { createMockActionContext } from "../mocks/actionContext"
import { createDialogMock } from "../mocks/dialog"

vi.mock("../../actions", () => ({
  logout: vi.fn(async () => Ok.EMPTY),
}))

function context(): ReadyActionContext {
  return { ...createMockActionContext(), dialog: createDialogMock()[0] }
}

suite("logout command", function () {
  beforeEach(function () {
    vi.mocked(actions.logout).mockReset().mockResolvedValue(Ok.EMPTY)
  })

  test("logs out without asking, and says so in the status bar", async function () {
    const actionContext = context()

    await logout(actionContext)

    expect(actionContext.dialog.confirm).not.toHaveBeenCalled()
    expect(actions.logout).toHaveBeenCalledOnce()
    expect(actionContext.dialog.statusMessage).toHaveBeenCalledExactlyOnceWith("Logged out.")
    expect(actionContext.dialog.notification).not.toHaveBeenCalled()
  })

  test("shows that it logs out from the click", async function () {
    const actionContext = context()

    const loggingOut = logout(actionContext)

    expect(actionRegistry.running).toMatchObject([
      { key: "logout", label: "Logging out", feedback: { kind: "notification" } },
    ])
    await loggingOut
  })

  test("a second click while logging out waits for the first logout", async function () {
    const finished = Promise.withResolvers<void>()
    vi.mocked(actions.logout).mockImplementation(async () => {
      await finished.promise
      return Ok.EMPTY
    })
    const actionContext = context()

    const first = logout(actionContext)
    const second = logout(actionContext)
    finished.resolve()
    await Promise.all([first, second])

    expect(actions.logout).toHaveBeenCalledOnce()
    expect(actionContext.dialog.statusMessage).toHaveBeenCalledOnce()
  })

  test("reports a failure once, through withOperation, and announces no success", async function () {
    vi.mocked(actions.logout).mockResolvedValue(Err(new Error("deauthentication failed")))
    const actionContext = context()

    await logout(actionContext)

    expect(actionContext.dialog.statusMessage).not.toHaveBeenCalled()
    expect(actionContext.dialog.reportError).toHaveBeenCalledOnce()
  })
})
