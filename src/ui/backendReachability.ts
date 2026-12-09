import * as vscode from "vscode"

import type { BackendKind } from "../../shared/lib"

/** Which backends answered the last course refresh, as far as this window knows. */
class BackendReachability {
  private readonly _unreachable = new Set<BackendKind>()
  private readonly _changed = new vscode.EventEmitter<void>()

  /** Fires when a backend becomes reachable or unreachable. */
  public readonly onDidChange = this._changed.event

  public isReachable(backend: BackendKind): boolean {
    return !this._unreachable.has(backend)
  }

  /** Whether any backend failed to answer, so what is shown may be out of date. */
  public get isAnyUnreachable(): boolean {
    return this._unreachable.size > 0
  }

  public set(backend: BackendKind, isReachable: boolean): void {
    if (isReachable === this.isReachable(backend)) {
      return
    }
    if (isReachable) {
      this._unreachable.delete(backend)
    } else {
      this._unreachable.add(backend)
    }
    this._changed.fire()
  }
}

export const backendReachability = new BackendReachability()
