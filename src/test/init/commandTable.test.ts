import { vi } from "vitest"
import * as vscode from "vscode"

import { CommandTable } from "../../init/commandTable"
import { actionRegistry } from "../../ui/actionRegistry"
import { createDialogMock } from "../mocks/dialog"
import { runningLabels } from "../support/actions"

const COMMANDS = [
  { command: "tmc.one", title: "One..." },
  { command: "tmc.two", title: "Two" },
]

suite("CommandTable", function () {
  let handlers: Map<string, (...args: unknown[]) => Promise<unknown>>

  beforeEach(function () {
    handlers = new Map()
    vi.spyOn(vscode.commands, "registerCommand").mockImplementation(((
      id: string,
      handler: (...args: unknown[]) => Promise<unknown>,
    ) => {
      handlers.set(id, handler)
      return { dispose: vi.fn() }
    }) as typeof vscode.commands.registerCommand)
  })

  afterEach(function () {
    vi.restoreAllMocks()
  })

  test("registers every manifest command at once, before any is defined", function () {
    const subscriptions: unknown[] = []
    const table = new CommandTable({ subscriptions } as never, createDialogMock()[0], COMMANDS)

    expect([...handlers.keys()]).toEqual(["tmc.one", "tmc.two"])
    expect(subscriptions).toHaveLength(2)
    expect(table.definedIds).toEqual([])
  })

  test("a command run before activation defines it says TestMyCode is starting, then runs", async function () {
    const table = new CommandTable({ subscriptions: [] }, createDialogMock()[0], COMMANDS)
    const run = vi.fn(async (argument: string) => argument)

    const ran = handlers.get("tmc.one")?.("x")
    expect(runningLabels()).toEqual(["Starting TestMyCode"])
    table.define("tmc.one", { kind: "action" }, run)
    table.markActivated()

    expect(await ran).toBe("x")
    expect(actionRegistry.running).toEqual([])
  })

  test("a command activation never defined says it is unavailable, under its title", async function () {
    const [dialog] = createDialogMock()
    const table = new CommandTable({ subscriptions: [] }, dialog, COMMANDS)
    table.markActivated()

    await handlers.get("tmc.one")?.()

    expect(dialog.errorNotification).toHaveBeenCalledExactlyOnceWith(
      "One is not available: TestMyCode did not start properly.",
    )
  })

  test("refuses a command the manifest does not contribute, or one defined twice", function () {
    const table = new CommandTable({ subscriptions: [] }, createDialogMock()[0], COMMANDS)
    table.define("tmc.one", { kind: "action" }, () => {})

    expect(() => table.define("tmc.three", { kind: "action" }, () => {})).toThrow()
    expect(() => table.define("tmc.one", { kind: "action" }, () => {})).toThrow()
  })
})
