import { spawnSync } from "node:child_process"
import * as fs from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"

const EXERCISE = resolve(
  __dirname,
  "..",
  "backend",
  "resources",
  "test-python-course",
  "part01-01_passing_exercise",
)

/**
 * Runs the Python test runner once on Windows, the way tmc-langs does, before any test.
 *
 * A first Python start there takes 2-10 s (under 1 s warm), which a test waiting on results
 * cannot tell from a lost click. Never fails: without Python the first test just runs cold.
 */
export default function warmUpPython(): void {
  if (process.platform !== "win32" || !fs.existsSync(join(EXERCISE, "tmc"))) {
    return
  }
  // A copy, so the run leaves no results or caches in what the mock backend serves.
  const copy = fs.mkdtempSync(join(tmpdir(), "tmc-python-warm-up-"))
  try {
    fs.cpSync(EXERCISE, copy, { recursive: true })
    const startedAt = Date.now()
    const run = spawnSync("py", ["-3", "-m", "tmc"], { cwd: copy, timeout: 120_000 })
    console.log(
      `Warmed up Python in ${Date.now() - startedAt} ms (${run.error?.message ?? `exit ${run.status}`})`,
    )
  } finally {
    fs.rmSync(copy, { recursive: true, force: true })
  }
}
