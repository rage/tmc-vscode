import * as fs from "fs"
import * as path from "path"

// Terms the student-facing glossary replaces; matched case-insensitively against lowercased text.
const BANNED_TERMS: (string | RegExp)[] = [
  "courses.mooc.fi account",
  "TMC account",
  "Sign In",
  "session expired",
  "session has expired",
  "session ended",
  "session has ended",
  "Could not refresh",
  "Course Details",
  "Add a Course",
  "Add Course...",
  "Add Course…",
  "passed locally",
  "Submit Solution",
  "Send for grading",
  "Exercise passed",
  "All tests passed on the server",
  "Not passed yet",
  "Share Exercise via Paste",
  "Send to courses.mooc.fi paste",
  "Download Old Submission",
  "Show History",
  "Reveal in Courses View",
  "Courses view",
  "course home",
  "Open in Course Material",
  "The teacher has not chosen",
  "·",
  "TestMyCode tools",
  "AI assistance",
  "Restricted Mode",
  "Extension Host",
  "was cancelled",
  // A Retry label, not `RetryOffer` and the like.
  /(>\s*|["'`])retry(\s*<|["'`])/,
]

// Hits that are not student-facing text, as "file: term". Keep each one justified.
const ALLOWED: string[] = [
  // VS Code shows the trust capability's description in its own Restricted Mode view.
  "package.json: Restricted Mode",
  // Course Home, the results screen's way on from a finished last exercise.
  "webview-ui/src/panels/ExerciseSubmission.svelte: course home",
  // A log summary built before the Logger call that prints it.
  "src/api/aiRestriction.ts: AI assistance",
  // The log banner.
  "src/extension.ts: TestMyCode tools",
  // Course Home, the block's way on from a finished last exercise.
  "webview-ui/src/panels/sidebar/ExerciseBlock.svelte: course home",
  // A console message for developers.
  "webview-ui/src/utilities/vscode.ts: Extension Host",
]

const repoRoot = path.join(__dirname, "..", "..")

const walk = (dir: string): string[] =>
  fs
    .readdirSync(path.join(repoRoot, dir), { recursive: true, encoding: "utf8" })
    .map((file) => path.join(dir, file))
    .filter((file) => /\.(ts|svelte|md)$/.test(file))
    .filter((file) => !/(\.test\.ts$|[/\\](test|test-integration|generated)[/\\])/.test(file))

/** The student-facing sources: host and webview code, shared code, the manifest, walkthrough. */
function scannedFiles(): string[] {
  return [
    ...walk("src"),
    ...walk("shared"),
    ...walk(path.join("webview-ui", "src")),
    ...walk(path.join("media", "walkthrough")),
    "package.json",
  ].toSorted()
}

/** `source` without comments, which name things for developers rather than students. */
function withoutComments(file: string, source: string): string {
  if (!/\.(ts|svelte)$/.test(file)) {
    return source
  }
  return (
    source
      .replaceAll(/\/\*[\s\S]*?\*\//g, "")
      .replaceAll(/<!--[\s\S]*?-->/g, "")
      // Not `://`, so URLs in strings survive.
      .replaceAll(/(^|[^:"'`])\/\/.*$/gm, "$1")
  )
}

/** Log lines are for developers too. */
function withoutLogCalls(source: string): string {
  return source.replaceAll(/Logger\.(trace|debug|info|warn|error)\([\s\S]*?\)\n/g, "")
}

/** Every banned term in the in-scope sources, as "file: term". */
function bannedTermHits(): string[] {
  return scannedFiles().flatMap((file) => {
    const raw = fs.readFileSync(path.join(repoRoot, file), "utf8")
    const text = withoutLogCalls(withoutComments(file, raw)).toLowerCase()
    return BANNED_TERMS.filter((term) =>
      typeof term === "string" ? text.includes(term.toLowerCase()) : term.test(text),
    ).map((term) => `${file.split(path.sep).join("/")}: ${String(term)}`)
  })
}

suite("student-facing text follows the glossary", function () {
  test("no in-scope source uses a banned term", function () {
    expect(bannedTermHits().filter((hit) => !ALLOWED.includes(hit))).toEqual([])
  })

  test("every allowed exception still occurs, so the list does not go stale", function () {
    const hits = bannedTermHits()
    expect(ALLOWED.filter((allowed) => !hits.includes(allowed))).toEqual([])
  })

  test("no command is titled just Close", function () {
    const manifest = JSON.parse(fs.readFileSync(path.join(repoRoot, "package.json"), "utf8")) as {
      contributes: { commands: { command: string; title: string }[] }
    }
    const bare = manifest.contributes.commands.filter(({ title }) => title === "Close")
    expect(bare.map(({ command }) => command)).toEqual([])
  })
})
