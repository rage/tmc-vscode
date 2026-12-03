import { randomUUID } from "crypto"

import type * as vscode from "vscode"

/** Which instance's write, and which of its writes, the stored values last came from. */
interface WriteStamp {
  writer: string
  seq: number
}

/** Where the latest write's stamp is stored; `keys` leaves it out. */
export const WRITE_STAMP_KEY = "serialized-memento-write"

/**
 * A memento whose updates reach VS Code one at a time, each after the previous one settles, and
 * that does not read its own older writes back.
 *
 * VS Code can drop an update that overlaps another of the extension's, so the extension writes
 * `context.globalState` and `context.workspaceState` only through one of these, created once at
 * activation. `get` and `keys` already reflect an update that is still queued; a failed update
 * rejects its own promise and leaves the queue running.
 *
 * VS Code's main process also echoes each write back some 200 ms later, carrying what it then
 * holds: a write made since, not yet flushed to it, reads as reverted until its own echo, and a
 * write in between stores the reverted values. So each write stamps the stored values, and while
 * they carry an older stamp of this instance, the keys it wrote read as it last wrote them and
 * its next write stores them again.
 */
export class SerializedMemento implements vscode.Memento {
  /** The latest queued value of each key whose update has not settled yet. */
  private readonly _queued = new Map<string, { value: unknown }>()
  private _lastWrite: Promise<unknown> = Promise.resolve()
  private readonly _writer = randomUUID()
  /** The sequence number of this instance's latest write. */
  private _seq = 0
  /** Each key this instance wrote, as its latest settled write stored it. */
  private readonly _written = new Map<string, unknown>()

  public constructor(private readonly _memento: vscode.Memento) {}

  public keys(): readonly string[] {
    const keys = new Set(this._memento.keys())
    keys.delete(WRITE_STAMP_KEY)
    const overrides = new Map(this._isEchoingOwnOlderWrite() ? this._written : [])
    for (const [key, { value }] of this._queued) {
      overrides.set(key, value)
    }
    for (const [key, value] of overrides) {
      if (value === undefined) {
        keys.delete(key)
      } else {
        keys.add(key)
      }
    }
    return [...keys]
  }

  public get<T>(key: string): T | undefined
  public get<T>(key: string, defaultValue: T): T
  public get<T>(key: string, defaultValue?: T): T | undefined {
    const queued = this._queued.get(key)
    let value: unknown
    if (queued) {
      value = queued.value
    } else if (this._written.has(key) && this._isEchoingOwnOlderWrite()) {
      value = this._written.get(key)
    } else {
      value = this._memento.get(key)
    }
    return value === undefined ? defaultValue : (value as T)
  }

  public update(key: string, value: unknown): Promise<void> {
    const queued = { value }
    this._queued.set(key, queued)
    const write = this._lastWrite
      .then(() => this._write(key, value))
      .finally(() => {
        if (this._queued.get(key) === queued) {
          this._queued.delete(key)
        }
      })
    this._lastWrite = write.catch(() => undefined)
    return write
  }

  private async _write(key: string, value: unknown): Promise<void> {
    const reverted = this._isEchoingOwnOlderWrite()
      ? [...this._written].filter(([writtenKey]) => writtenKey !== key)
      : []
    const stamp: WriteStamp = { writer: this._writer, seq: ++this._seq }
    // In one tick: VS Code stores an extension's keys as one value, so they land in one write.
    await Promise.all([
      ...reverted.map(([revertedKey, revertedValue]) =>
        this._memento.update(revertedKey, revertedValue),
      ),
      this._memento.update(key, value),
      this._memento.update(WRITE_STAMP_KEY, stamp),
    ])
    this._written.set(key, asStored(value))
  }

  private _isEchoingOwnOlderWrite(): boolean {
    const stamp = this._memento.get<WriteStamp>(WRITE_STAMP_KEY)
    return stamp?.writer === this._writer && stamp.seq < this._seq
  }
}

/** `value` as VS Code stores it: JSON, with `undefined` properties dropped. */
function asStored(value: unknown): unknown {
  return value === undefined ? undefined : JSON.parse(JSON.stringify(value))
}
