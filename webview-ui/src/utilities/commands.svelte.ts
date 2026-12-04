import { getContext, setContext } from "svelte"

import type {
  CourseDetailsPanel,
  ExerciseSubmissionPanel,
  Remedy,
  RunnableCommand,
} from "../../../shared/lib"
import { runnableCommandKey } from "../../../shared/lib"
import { runningActions } from "./runningActions.svelte"
import { vscode } from "./vscode"

/** Runs the commands a screen's buttons offer, such as an error's remedies. */
export interface CommandRunner {
  /** Asks the host to run `command`, unless it is pending already. */
  run: (command: RunnableCommand) => void
  /** Whether `command` runs, or was asked for here and not yet started by the host. */
  isPending: (command: RunnableCommand) => boolean
}

const COMMAND_RUNNER = Symbol("commandRunner")

/**
 * Runs the commands of `panel`'s buttons as actions the host settles, for every component under
 * the screen. Call during the screen's component initialization.
 */
export function provideCommandRunner(
  panel: CourseDetailsPanel | ExerciseSubmissionPanel,
): CommandRunner {
  const sourcePanel = { id: panel.id, type: panel.type }
  const runner: CommandRunner = {
    run(command) {
      runningActions.start(runnableCommandKey(command), (actionId) => ({
        type: "runCommand",
        command,
        sourcePanel,
        actionId,
      }))
    },
    isPending: (command) => runningActions.isPending(runnableCommandKey(command)),
  }
  setContext(COMMAND_RUNNER, runner)
  return runner
}

/**
 * The {@link CommandRunner} of the screen the calling component is in; on a screen that provides
 * none, one that runs each command untracked. Call during component initialization.
 */
export function commandRunner(): CommandRunner {
  return (
    getContext<CommandRunner | undefined>(COMMAND_RUNNER) ?? {
      run: (command) => void vscode.postMessage({ type: "runCommand", command }),
      isPending: () => false,
    }
  )
}

/** The button for a failure's remedy: runs its command on `commands`, or opens its link. */
export function remedyButton(
  remedy: Remedy,
  commands: CommandRunner,
): { label: string; onclick: () => void; pending: boolean } {
  if ("url" in remedy) {
    const { label, url } = remedy
    return {
      label,
      pending: false,
      onclick: () => vscode.postMessage({ type: "openLinkInBrowser", url }),
    }
  }
  const { label, command } = remedy
  return { label, pending: commands.isPending(command), onclick: () => commands.run(command) }
}
