import * as vscode from "vscode"

import type { SubmissionSizePanel } from "../../shared/lib"

/**
 * Carries the submission size screens the actions and commands open to the side panel, which
 * subscribes at activation, so they need not know the panel.
 */
class SubmissionSizeScreens {
  private readonly _opened = new vscode.EventEmitter<SubmissionSizePanel>()

  /** Fires with a screen the side panel then shows, focused. */
  public readonly onDidOpen = this._opened.event

  public open(panel: SubmissionSizePanel): void {
    this._opened.fire(panel)
  }
}

export const submissionSizeScreens = new SubmissionSizeScreens()
