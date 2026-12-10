import { Ok } from "ts-results"
import * as vscode from "vscode"

import { ActionKeys, toError } from "../../shared/lib"
import type Dialog from "../api/dialog"
import { runAction } from "../ui/actionRegistry"
import { Logger } from "../utilities"

/** A command as the manifest contributes it. */
export interface ManifestCommand {
  command: string
  title: string
}

/** The commands `packageJSON` contributes. */
export function manifestCommandsOf(packageJSON: unknown): ManifestCommand[] {
  return (
    (packageJSON as { contributes?: { commands?: ManifestCommand[] } } | undefined)?.contributes
      ?.commands ?? []
  )
}

/** What opens the moment an instant command runs, before anything slow. */
export type InstantUi =
  | "quickPick"
  | "panel"
  | "modal"
  | "fileDialog"
  | "browser"
  | "settings"
  | "view"
  | "output"
  | "walkthrough"
  | "fileManager"
  | "clipboard"

/**
 * How a command shows that it runs, so none can be silent: `action` when its work runs through
 * `runAction`; `instant` when it opens `ui` at once and anything slow after that is its own action.
 */
export type CommandFeedback = { kind: "action" } | { kind: "instant"; ui: InstantUi }

interface CommandDefinition {
  feedback: CommandFeedback
  run: (...args: never[]) => unknown
}

/**
 * Every command the manifest contributes, registered with VS Code as activation starts.
 *
 * A command runs what {@link define} gave it. Run before its definition, it says TestMyCode is
 * starting and runs once defined; never defined, it says why it cannot run. A handler's throw is
 * reported, as VS Code would drop it.
 */
export class CommandTable {
  private readonly _definitions = new Map<string, CommandDefinition>()
  private readonly _activated = Promise.withResolvers<void>()
  private readonly _ids: readonly string[]

  /** @param commands The manifest's `contributes.commands`. */
  public constructor(
    context: Pick<vscode.ExtensionContext, "subscriptions">,
    private readonly _dialog: Dialog,
    private readonly _commands: readonly ManifestCommand[],
  ) {
    this._ids = _commands.map(({ command }) => command)
    for (const id of this._ids) {
      context.subscriptions.push(
        vscode.commands.registerCommand(id, (...args: unknown[]) => this._run(id, args)),
      )
    }
  }

  /** Gives command `id` its handler and how it shows that it runs. */
  public define<Args extends unknown[]>(
    id: string,
    feedback: CommandFeedback,
    run: (...args: Args) => unknown,
  ): void {
    if (!this._ids.includes(id)) {
      throw new Error(`${id} is not a command the manifest contributes`)
    }
    if (this._definitions.has(id)) {
      throw new Error(`${id} is defined twice`)
    }
    this._definitions.set(id, { feedback, run: run as CommandDefinition["run"] })
  }

  /** How `id` shows that it runs; `undefined` until it is defined. */
  public feedbackOf(id: string): CommandFeedback | undefined {
    return this._definitions.get(id)?.feedback
  }

  public get definedIds(): string[] {
    return [...this._definitions.keys()]
  }

  /** Activation is over: what is defined now is all there is. */
  public markActivated(): void {
    this._activated.resolve()
  }

  private async _run(id: string, args: unknown[]): Promise<unknown> {
    if (!this._definitions.has(id)) {
      await runAction(
        this._dialog,
        {
          key: ActionKeys.global("startup"),
          label: "Starting TestMyCode",
          feedback: { kind: "notification" },
          whenRunning: "join",
          failure: { failure: "TestMyCode did not start." },
        },
        async () => {
          await this._activated.promise
          return Ok.EMPTY
        },
      )
    }
    const definition = this._definitions.get(id)
    if (!definition) {
      Logger.warn(`${id} ran, but this activation could not set it up`)
      void this._dialog.errorNotification(
        `${this._titleOf(id)} is not available: TestMyCode did not start properly.`,
      )
      return undefined
    }
    try {
      return await (definition.run as (...args: unknown[]) => unknown)(...args)
    } catch (e) {
      void this._dialog.reportError(`Could not run ${this._titleOf(id)}.`, toError(e))
      return undefined
    }
  }

  /** `id`'s title as the manifest declares it, without a trailing ellipsis. */
  private _titleOf(id: string): string {
    const title = this._commands.find(({ command }) => command === id)?.title
    return title ? title.replace(/(\.\.\.|…)$/, "") : id
  }
}
