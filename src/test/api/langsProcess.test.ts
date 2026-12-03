import { vi } from "vitest"

import Langs from "../../api/langs"
import { CLI_PROCESS_TIMEOUT, TEST_PROCESS_TIMEOUT } from "../../config/constants"
import {
  CliCrashedError,
  ConnectionTimeoutError,
  EmptyLangsResponseError,
  LangsResponseSchemaError,
  presentationFor,
  SpawnError,
  TimeoutError,
} from "../../errors"
import { Logger } from "../../utilities/logger"
import { idOfTmcExercise } from "../fixtures/identifiers"

type FakeListener = (...args: unknown[]) => void

interface FakeStream {
  on: (event: string, listener: FakeListener) => FakeStream
  setEncoding: (encoding: BufferEncoding) => FakeStream
  destroy: () => void
  emit: (event: string, ...args: unknown[]) => void
}

interface FakeChildProcess extends FakeStream {
  pid: number
  stdout: FakeStream
  stderr: FakeStream
  stdin: { write: (chunk: string) => void }
}

// The CLI boundary has no seam of its own, so the tests drive it by replacing
// `child_process.spawn` with a process whose streams and lifecycle events they emit.
const spawnedProcesses: FakeChildProcess[] = vi.hoisted(() => [])
const killedPids: number[] = vi.hoisted(() => [])

// Buffers are delivered decoded only once an encoding is set, the way a real
// stream does it -- otherwise a character split across two chunks is not observable.
const makeStream = (): FakeStream => {
  const listeners = new Map<string, FakeListener[]>()
  let decoder: InstanceType<typeof TextDecoder> | undefined
  const stream: FakeStream = {
    on: (event, listener) => {
      listeners.set(event, [...(listeners.get(event) ?? []), listener])
      return stream
    },
    setEncoding: (encoding) => {
      decoder = new TextDecoder(encoding)
      return stream
    },
    destroy: (): void => {},
    emit: (event, ...args) => {
      let params = args
      if (event === "data" && decoder && Buffer.isBuffer(args[0])) {
        const text = decoder.decode(args[0], { stream: true })
        if (text === "") {
          return
        }
        params = [text, ...args.slice(1)]
      }
      for (const listener of listeners.get(event) ?? []) {
        listener(...params)
      }
    },
  }
  return stream
}

vi.mock("child_process", () => {
  return {
    spawn: (): FakeChildProcess => {
      const langsProcess: FakeChildProcess = {
        ...makeStream(),
        pid: 1000 + spawnedProcesses.length,
        stdout: makeStream(),
        stderr: makeStream(),
        stdin: { write: (): void => {} },
      }
      spawnedProcesses.push(langsProcess)
      return langsProcess
    },
    execFile: (
      _command: string,
      args: string[],
      _options: unknown,
      callback: (error: Error | null) => void,
    ): void => {
      killedPids.push(Number(args[1]))
      callback(null)
    },
  }
})

// Process groups the runner signalled. `process.kill` is stubbed rather than let through:
// the fake pids below name no real process, so a real signal could land on an unrelated
// group.
const killedProcessGroups: number[] = []

/**
 * Pids whose whole tree the runner killed, by whichever mechanism the platform uses:
 * one signal to the child's own process group on POSIX, a `taskkill /T` on Windows.
 */
function killedProcessTrees(): number[] {
  return process.platform === "win32" ? killedPids : killedProcessGroups
}

function newLangs(): Langs {
  return new Langs("dummy-cli-path", "test-client", "1.0.0")
}

function lastProcess(): FakeChildProcess {
  const langsProcess = spawnedProcesses.at(-1)
  if (!langsProcess) {
    throw new Error("the CLI was never spawned")
  }
  return langsProcess
}

function writeStdout(langsProcess: FakeChildProcess, ...lines: string[]): void {
  langsProcess.stdout.emit("data", lines.join("\n") + "\n")
}

/** The process `exit` and the stdout `end` race; the runner settles only once both fired. */
function endProcess(
  langsProcess: FakeChildProcess,
  order: "exit-first" | "end-first" = "exit-first",
): void {
  const exit = (): void => langsProcess.emit("exit", 0)
  const end = (): void => langsProcess.stdout.emit("end")
  if (order === "exit-first") {
    exit()
    end()
  } else {
    end()
    exit()
  }
}

const TOKEN = "super-secret-refresh-token"

function loggedInLine(): string {
  return JSON.stringify({
    "output-kind": "output-data",
    status: "finished",
    message: "logged in",
    result: "logged-in",
    data: null,
  })
}

/** The envelope a command that returns no data ends with, e.g. `settings set`. */
function executedCommandLine(): string {
  return JSON.stringify({
    "output-kind": "output-data",
    status: "finished",
    message: "set setting",
    result: "executed-command",
    data: null,
  })
}

/** A login envelope carrying a live token, rejected because `status` is not a known value. */
function driftedTokenLine(): string {
  return JSON.stringify({
    "output-kind": "output-data",
    status: "aborted",
    message: "logged in",
    result: "logged-in",
    data: {
      "output-data-kind": "token",
      "output-data": { access_token: TOKEN, refresh_token: TOKEN },
    },
  })
}

/** Replaces every `Logger` sink with a recorder, so a test can assert what was written. */
function captureLogs(): unknown[][] {
  const captured: unknown[][] = []
  for (const level of ["debug", "info", "warn", "error"] as const) {
    vi.spyOn(Logger, level).mockImplementation((...params: unknown[]): void => {
      captured.push(params)
    })
  }
  return captured
}

function loggedText(captured: unknown[][]): string {
  return captured
    .flat()
    .map((param) => (typeof param === "string" ? param : (JSON.stringify(param) ?? "")))
    .join("\n")
}

function crashedLine(message: string): string {
  return JSON.stringify({
    "output-kind": "output-data",
    status: "crashed",
    message,
    result: "error",
    data: null,
  })
}

/** Cuts `text` at a UTF-8 continuation byte, so the two halves split a character. */
function splitMidCharacter(text: string): [Buffer, Buffer] {
  const bytes = Buffer.from(text, "utf8")
  const at = bytes.findIndex((byte) => (byte & 0xc0) === 0x80)
  if (at <= 0) {
    throw new Error("the text has no multi-byte character to split")
  }
  return [bytes.subarray(0, at), bytes.subarray(at)]
}

beforeEach(function () {
  spawnedProcesses.length = 0
  killedPids.length = 0
  killedProcessGroups.length = 0
  vi.spyOn(process, "kill").mockImplementation(((pid: number): true => {
    killedProcessGroups.push(-pid)
    return true
  }) as typeof process.kill)
})

afterEach(function () {
  vi.restoreAllMocks()
})

suite("Langs CLI process failures", function () {
  const panicMessage = "Process panicked unexpectedly with message: index out of bounds"

  test("a panic is reported with the CLI's panic message", async function () {
    const langs = newLangs()
    const pending = langs.getTmcOrganizations()
    const langsProcess = lastProcess()
    writeStdout(langsProcess, crashedLine(panicMessage))
    endProcess(langsProcess)

    const result = await pending
    expect(result.err).toBe(true)
    expect((result.val as Error).message).toContain(panicMessage)
    expect(result.val).toBeInstanceOf(CliCrashedError)
  })

  test("a panic on a command expecting no data is reported the same way", async function () {
    const langs = newLangs()
    const pending = langs.isAuthenticated()
    const langsProcess = lastProcess()
    writeStdout(langsProcess, crashedLine(panicMessage))
    endProcess(langsProcess)

    const result = await pending
    expect(result.err).toBe(true)
    expect((result.val as Error).message).toContain(panicMessage)
  })

  test("a CLI that cannot be started is reported as a spawn failure", async function () {
    const langs = newLangs()
    const pending = langs.isAuthenticated()
    const langsProcess = lastProcess()
    langsProcess.stderr.emit("data", "permission denied")
    langsProcess.emit(
      "error",
      Object.assign(new Error("spawn dummy-cli-path EACCES"), { errno: -13, code: "EACCES" }),
    )

    const result = await pending
    expect(result.val).toBeInstanceOf(SpawnError)
    expect((result.val as SpawnError).message).toContain("EACCES")
    expect((result.val as SpawnError).details).toBe("permission denied")
  })

  // Chunk boundaries fall wherever the pipe's buffer does, not at line ends.
  test("stderr split across chunks reads as it was written", async function () {
    const langs = newLangs()
    const pending = langs.isAuthenticated()
    const langsProcess = lastProcess()
    langsProcess.stderr.emit("data", "permission ")
    langsProcess.stderr.emit("data", "denied\nsecond line")
    langsProcess.emit("error", new Error("spawn dummy-cli-path ENOENT"))

    expect(((await pending).val as SpawnError).details).toBe("permission denied\nsecond line")
  })

  test("stderr past the retention cap keeps the newest output and counts the rest", async function () {
    const langs = newLangs()
    const pending = langs.isAuthenticated()
    const langsProcess = lastProcess()
    const filler = "x".repeat(8 * 1024)
    langsProcess.stderr.emit("data", `oldest ${filler}`)
    for (let written = 0; written < 16; written++) {
      langsProcess.stderr.emit("data", filler)
    }
    langsProcess.stderr.emit("data", `newest ${filler}`)
    langsProcess.emit("error", new Error("spawn dummy-cli-path ENOENT"))

    const retained = ((await pending).val as SpawnError).details ?? ""
    expect(retained).toContain("newest")
    expect(retained).not.toContain("oldest")
    expect(retained).toContain("bytes of earlier stderr dropped")
    expect(retained.length).toBeLessThan(80 * 1024)
  })

  test("a macOS architecture mismatch carries the Rosetta instructions", async function () {
    const langs = newLangs()
    const pending = langs.isAuthenticated()
    const langsProcess = lastProcess()
    langsProcess.emit(
      "error",
      Object.assign(new Error("spawn Unknown system error -88"), { errno: -88 }),
    )

    const result = await pending
    expect(result.val).toBeInstanceOf(SpawnError)
    expect((result.val as SpawnError).message).toContain("softwareupdate --install-rosetta")
  })
})

suite("Langs CLI process output", function () {
  test("the result settles when exit precedes the stdout end", async function () {
    const langs = newLangs()
    const pending = langs.isAuthenticated()
    const langsProcess = lastProcess()
    writeStdout(langsProcess, loggedInLine())
    endProcess(langsProcess, "exit-first")

    expect(await pending).toEqual(expect.objectContaining({ val: true }))
  })

  test("the result settles after a grace period when a descendant holds stdout open past exit", async function () {
    vi.useFakeTimers()
    try {
      const captured = captureLogs()
      const langs = newLangs()
      const pending = langs.isAuthenticated()
      const langsProcess = lastProcess()
      writeStdout(langsProcess, loggedInLine())
      langsProcess.emit("exit", 0)

      await vi.advanceTimersByTimeAsync(2000)
      let settled = false
      void pending.then(() => (settled = true))
      await vi.advanceTimersByTimeAsync(0)
      expect(settled).toBe(false)

      await vi.advanceTimersByTimeAsync(1500)
      expect(await pending).toEqual(expect.objectContaining({ val: true }))
      expect(loggedText(captured)).toContain("stayed open")
    } finally {
      vi.useRealTimers()
    }
  })

  test("the grace period is not started when stdout already ended", async function () {
    vi.useFakeTimers()
    try {
      const captured = captureLogs()
      const langs = newLangs()
      const pending = langs.isAuthenticated()
      const langsProcess = lastProcess()
      writeStdout(langsProcess, loggedInLine())
      endProcess(langsProcess, "end-first")
      await pending
      await vi.advanceTimersByTimeAsync(10_000)

      expect(loggedText(captured)).not.toContain("stayed open")
    } finally {
      vi.useRealTimers()
    }
  })

  test("the result settles when the stdout end precedes exit", async function () {
    const langs = newLangs()
    const pending = langs.isAuthenticated()
    const langsProcess = lastProcess()
    writeStdout(langsProcess, loggedInLine())
    endProcess(langsProcess, "end-first")

    expect(await pending).toEqual(expect.objectContaining({ val: true }))
  })

  test("a character split across two chunks arrives intact", async function () {
    const message = "Testit epäonnistuivat: ääkköset"
    const langs = newLangs()
    const pending = langs.getTmcOrganizations()
    const langsProcess = lastProcess()
    const [head, tail] = splitMidCharacter(crashedLine(message) + "\n")
    langsProcess.stdout.emit("data", head)
    langsProcess.stdout.emit("data", tail)
    endProcess(langsProcess)

    const result = await pending
    expect((result.val as Error).message).toContain(message)
  })

  test("a process that writes nothing reports an empty response with how it ended", async function () {
    const langs = newLangs()
    const pending = langs.isAuthenticated()
    const langsProcess = lastProcess()
    langsProcess.emit("exit", 139)
    langsProcess.stdout.emit("end")

    const result = await pending
    expect(result.val).toBeInstanceOf(EmptyLangsResponseError)
    expect((result.val as EmptyLangsResponseError).exitCode).toBe(139)
  })

  test("a spawn that fails as busy is tried once more, and the second run's answer counts", async function () {
    vi.useFakeTimers()
    try {
      const langs = newLangs()
      const pending = langs.isAuthenticated()
      const first = lastProcess()
      first.emit("error", Object.assign(new Error("spawn EBUSY"), { code: "EBUSY" }))
      await vi.advanceTimersByTimeAsync(600)

      const second = lastProcess()
      expect(second).not.toBe(first)
      writeStdout(second, loggedInLine())
      endProcess(second)

      expect(await pending).toEqual(expect.objectContaining({ val: true }))
    } finally {
      vi.useRealTimers()
    }
  })

  test("a spawn that stays busy is reported after the one retry", async function () {
    vi.useFakeTimers()
    try {
      const langs = newLangs()
      const pending = langs.isAuthenticated()
      lastProcess().emit("error", Object.assign(new Error("spawn EBUSY"), { code: "EBUSY" }))
      await vi.advanceTimersByTimeAsync(600)
      lastProcess().emit("error", Object.assign(new Error("spawn EBUSY"), { code: "EBUSY" }))

      const result = await pending
      expect(result.val).toBeInstanceOf(SpawnError)
      expect(spawnedProcesses.filter((x) => x.pid >= 1000).length).toBeGreaterThanOrEqual(2)
    } finally {
      vi.useRealTimers()
    }
  })

  test("a spawn that fails with anything but busy is not retried", async function () {
    const langs = newLangs()
    const pending = langs.isAuthenticated()
    const before = spawnedProcesses.length
    lastProcess().emit("error", Object.assign(new Error("spawn EACCES"), { code: "EACCES" }))

    expect((await pending).val).toBeInstanceOf(SpawnError)
    expect(spawnedProcesses.length).toBe(before)
  })

  test("what a tool wrote to stdout outside the CLI's JSON reaches the error details", async function () {
    const langs = newLangs()
    const pending = langs.isAuthenticated()
    const langsProcess = lastProcess()
    writeStdout(langsProcess, "Error occurred during initialization of VM")
    endProcess(langsProcess)

    const result = await pending
    expect(result.val).toBeInstanceOf(EmptyLangsResponseError)
    expect((result.val as EmptyLangsResponseError).details).toContain(
      "Error occurred during initialization of VM",
    )
  })

  test("a credential in stdout outside the CLI's JSON is redacted from details and log", async function () {
    const accessToken = "Qx7mZ2pL9vR4tY8wK3nB6cF1hJ5dS0aGeUoIiPlMkNjHbVgCfXdZsAqWeRtYuIo1"
    const captured = captureLogs()
    const langs = newLangs()
    const pending = langs.isAuthenticated()
    const langsProcess = lastProcess()
    writeStdout(langsProcess, `debug: sending Authorization: Bearer ${accessToken}`)
    langsProcess.stderr.emit("data", `refresh_token=${accessToken.slice(0, 20)}`)
    langsProcess.stderr.emit("data", `${accessToken.slice(20)}\n`)
    endProcess(langsProcess)

    const details = ((await pending).val as EmptyLangsResponseError).details ?? ""
    expect(details).toContain("debug: sending Authorization:")
    expect(details).not.toContain(accessToken.slice(20))
    expect(loggedText(captured)).not.toContain(accessToken.slice(20))
    expect(loggedText(captured)).toContain("<redacted>")
  })

  test("output the CLI contract rejects reports the schema mismatch", async function () {
    const langs = newLangs()
    const pending = langs.isAuthenticated()
    const langsProcess = lastProcess()
    writeStdout(langsProcess, driftedTokenLine())
    endProcess(langsProcess)

    const result = await pending
    expect(result.val).toBeInstanceOf(LangsResponseSchemaError)
    expect((result.val as Error).message).toContain("output-data")
  })

  test("a rejected line never reaches the log", async function () {
    const captured = captureLogs()
    const langs = newLangs()
    const pending = langs.isAuthenticated()
    const langsProcess = lastProcess()
    writeStdout(langsProcess, driftedTokenLine())
    endProcess(langsProcess)
    await pending

    const text = loggedText(captured)
    expect(text).toContain("didn't match expected type")
    expect(text).not.toContain(TOKEN)
  })

  test("an oversized argument is logged as its length, not its value", async function () {
    const captured = captureLogs()
    const langs = newLangs()
    const closedExercises = Array.from({ length: 50 }, (_, i) => `part01-Part01_${i}.Sandbox`)
    const pending = langs.setSetting("closed-exercises-for:course", closedExercises)
    const langsProcess = lastProcess()
    writeStdout(langsProcess, executedCommandLine())
    endProcess(langsProcess)
    await pending

    const text = loggedText(captured)
    expect(text).toContain("closed-exercises-for:course")
    expect(text).toContain("characters>")
    expect(text).not.toContain("part01-Part01_0.Sandbox")
  })

  test("an unterminated tail never reaches the log", async function () {
    const captured = captureLogs()
    const langs = newLangs()
    const pending = langs.isAuthenticated()
    const langsProcess = lastProcess()
    writeStdout(langsProcess, loggedInLine())
    langsProcess.stdout.emit("data", `{"access_token":"${TOKEN}`)
    endProcess(langsProcess)

    expect(await pending).toEqual(expect.objectContaining({ val: true }))
    const text = loggedText(captured)
    expect(text).toContain("unterminated")
    expect(text).not.toContain(TOKEN)
  })

  test("a CLI notification is logged and delivered once per distinct message", async function () {
    const captured = captureLogs()
    const langs = newLangs()
    const delivered: string[] = []
    langs.on("notification", (notification) => delivered.push(notification.message))
    const testRun = langs.runTests("/exercise")
    const langsProcess = lastProcess()
    const warning = JSON.stringify({
      "output-kind": "notification",
      "notification-kind": "warning",
      message: "Your Python is out of date",
    })
    writeStdout(langsProcess, warning, warning)
    endProcess(langsProcess)
    await testRun.process

    expect(delivered).toEqual(["Your Python is out of date"])
    expect(loggedText(captured)).toContain("Your Python is out of date")
  })

  test("status updates reach the caller", async function () {
    const langs = newLangs()
    const deviceCodes: string[] = []
    const login = langs.authenticate((info) => deviceCodes.push(info.user_code))
    const langsProcess = lastProcess()
    writeStdout(
      langsProcess,
      JSON.stringify({
        "output-kind": "status-update",
        "update-data-kind": "mooc-device-login",
        finished: false,
        message: "Waiting for approval",
        "percent-done": 0,
        time: 1,
        data: {
          expires_in: 600,
          interval: 5,
          user_code: "ABCD-EFGH",
          verification_uri: "https://courses.mooc.fi/oauth_device",
          verification_uri_complete: null,
        },
      }),
      loggedInLine(),
    )
    endProcess(langsProcess)

    expect((await login.result).ok).toBe(true)
    expect(deviceCodes).toEqual(["ABCD-EFGH"])
  })
})

suite("Langs CLI process cancellation", function () {
  test("an interrupted process is reported as killed", async function () {
    const langs = newLangs()
    const login = langs.authenticate(() => {})
    const langsProcess = lastProcess()
    login.interrupt()
    endProcess(langsProcess)

    const result = await login.result
    expect((result.val as Error).message).toBe("The TestMyCode tools were stopped.")
    expect(killedProcessTrees()).toContain(langsProcess.pid)
  })

  test("a killed process is logged as killed, not as exiting cleanly", async function () {
    const captured = captureLogs()
    const langs = newLangs()
    const pending = langs.isAuthenticated()
    const langsProcess = lastProcess()
    langsProcess.emit("exit", null, "SIGTERM")
    langsProcess.stdout.emit("end")
    await pending

    const text = loggedText(captured)
    expect(text).toContain("Process was killed by SIGTERM after")
    expect(text).not.toContain("exited with code")
  })

  test("interrupting a process that already exited signals nothing", async function () {
    const langs = newLangs()
    const login = langs.authenticate(() => {})
    const langsProcess = lastProcess()
    endProcess(langsProcess)
    await login.result

    // The pid is the OS's to reuse by now, so the retained closure must be inert.
    login.interrupt()
    expect(killedProcessTrees()).toEqual([])
  })

  test("interrupting a process that failed to start signals nothing", async function () {
    const langs = newLangs()
    const login = langs.authenticate(() => {})
    const langsProcess = lastProcess()
    langsProcess.emit("error", Object.assign(new Error("spawn ENOENT"), { errno: -2 }))
    await login.result

    login.interrupt()
    expect(killedProcessTrees()).toEqual([])
  })

  test("a command with no limit of its own is killed after the default one", async function () {
    vi.useFakeTimers()
    try {
      const langs = newLangs()
      const pending = langs.listLocalExercises()
      const langsProcess = lastProcess()
      vi.advanceTimersByTime(CLI_PROCESS_TIMEOUT)

      expect((await pending).val).toBeInstanceOf(TimeoutError)
      expect(killedProcessTrees()).toContain(langsProcess.pid)
    } finally {
      vi.useRealTimers()
    }
  })

  test("a test run outlasts tmc-langs' own limit on the tests", async function () {
    vi.useFakeTimers()
    try {
      const langs = newLangs()
      const { process: pending } = langs.runTests("/exercise")
      const langsProcess = lastProcess()
      vi.advanceTimersByTime(5 * 60 * 1000)
      expect(killedProcessTrees()).toEqual([])

      vi.advanceTimersByTime(TEST_PROCESS_TIMEOUT)
      expect((await pending).val).toBeInstanceOf(TimeoutError)
      expect(killedProcessTrees()).toContain(langsProcess.pid)
    } finally {
      vi.useRealTimers()
    }
  })

  test("moving the projects directory is never killed for taking long", async function () {
    vi.useFakeTimers()
    try {
      const langs = newLangs()
      const moving = langs.moveProjectsDirectory("/new")
      const langsProcess = lastProcess()
      vi.advanceTimersByTime(24 * 60 * 60 * 1000)

      expect(killedProcessTrees()).toEqual([])
      endProcess(langsProcess)
      await moving
    } finally {
      vi.useRealTimers()
    }
  })

  test("a backend command that outlives its timeout is killed and reported as the server's", async function () {
    vi.useFakeTimers()
    try {
      const langs = newLangs()
      const pending = langs.isAuthenticated({ timeout: 5000 })
      const langsProcess = lastProcess()
      vi.advanceTimersByTime(5000)

      const result = await pending
      expect(result.val).toBeInstanceOf(ConnectionTimeoutError)
      expect(presentationFor(result.val as Error).message).toMatch(
        /^The server did not answer in time/,
      )
      expect((result.val as Error).message).toBe(
        "The TestMyCode tools did not finish within 5 s and were stopped.",
      )
      expect(killedProcessTrees()).toContain(langsProcess.pid)
    } finally {
      vi.useRealTimers()
    }
  })

  test("killAllProcesses kills an in-flight submit's process tree", async function () {
    const langs = newLangs()
    const submitting = langs.paste(idOfTmcExercise(101), "/ex")
    const langsProcess = lastProcess()

    langs.killAllProcesses()
    expect(killedProcessTrees()).toContain(langsProcess.pid)

    endProcess(langsProcess)
    expect((await submitting).err).toBe(true)
  })

  test("killAllProcesses kills an in-flight test run's process tree", async function () {
    const langs = newLangs()
    const running = langs.runTests("/ex")
    const langsProcess = lastProcess()

    langs.killAllProcesses()
    expect(killedProcessTrees()).toContain(langsProcess.pid)

    endProcess(langsProcess)
    expect((await running.process).err).toBe(true)
  })

  test("killAllProcesses leaves a download alone, so it can't be cut in half", async function () {
    const langs = newLangs()
    const downloading = langs.downloadTmcExercises([1], false, () => {})
    const langsProcess = lastProcess()

    langs.killAllProcesses()
    expect(killedProcessTrees()).toEqual([])

    endProcess(langsProcess)
    await downloading
  })

  test("killAllProcesses stops tracking a process once it settles", async function () {
    const langs = newLangs()
    const pasting = langs.paste(idOfTmcExercise(101), "/ex")
    const langsProcess = lastProcess()
    endProcess(langsProcess)
    await pasting

    langs.killAllProcesses()
    expect(killedProcessTrees()).toEqual([])
  })
})
