import { z } from "zod"

/** A submitted file, or a folder with the submitted files under it. */
export interface SubmissionSizeEntry {
  name: string
  /** Relative to the exercise folder, `/`-separated; empty for the exercise folder itself. */
  path: string
  isFolder: boolean
  /** A folder's is the sum over the submitted files under it. */
  bytes: number
  /** Submitted files under the entry; 1 for a file. */
  fileCount: number
  /** Largest first; empty for a file. */
  children: SubmissionSizeEntry[]
}

export const SubmissionSizeEntrySchema: z.ZodType<SubmissionSizeEntry> = z.lazy(() =>
  z.object({
    name: z.string(),
    path: z.string(),
    isFolder: z.boolean(),
    bytes: z.number(),
    fileCount: z.number(),
    children: z.array(SubmissionSizeEntrySchema),
  }),
)

/** What submitting an exercise would send, measured as the submission size limit counts it. */
export const SubmissionSizeReportSchema = z.object({
  /** Raw bytes of the submitted files, uncompressed: what the limit applies to. */
  totalBytes: z.number(),
  limitBytes: z.number(),
  isOverLimit: z.boolean(),
  /** The course set the limit for this exercise instead of leaving the default. */
  isLimitFromCourse: z.boolean(),
  root: SubmissionSizeEntrySchema,
})

export type SubmissionSizeReport = z.infer<typeof SubmissionSizeReportSchema>

const BYTES_PER_KB = 1000
const BYTES_PER_MB = 1_000_000

/**
 * `bytes` in decimal megabytes, or kilobytes below one megabyte, e.g. "2.4 MB" or "310 kB".
 *
 * @param rounding `up` for a size over a limit, so it never reads as equal to the limit.
 */
export function formatBytes(bytes: number, rounding: "nearest" | "up" = "nearest"): string {
  const round = rounding === "up" ? Math.ceil : Math.round
  const inUnit = (value: number): number => {
    const factor = value < 10 ? 10 : 1
    return round(value * factor) / factor
  }
  const kilobytes = inUnit(bytes / BYTES_PER_KB)
  if (bytes < BYTES_PER_MB && kilobytes < 1000) {
    // A file of a few bytes still takes some space.
    return `${number(bytes > 0 && kilobytes === 0 ? 0.1 : kilobytes)} kB`
  }
  return `${number(inUnit(bytes / BYTES_PER_MB))} MB`
}

function number(value: number): string {
  return value.toLocaleString("en-US", { maximumFractionDigits: 1 })
}

/** A size against its limit, e.g. "2.4 MB of 1 MB". */
export function sizeOfLimit(totalBytes: number, limitBytes: number): string {
  const rounding = totalBytes > limitBytes ? "up" : "nearest"
  return `${formatBytes(totalBytes, rounding)} of ${formatBytes(limitBytes)}`
}

/** The entry at `path` under `root`, `root` itself for the empty path. */
export function findSubmissionSizeEntry(
  root: SubmissionSizeEntry,
  path: string,
): SubmissionSizeEntry | undefined {
  if (path === "") {
    return root
  }
  let entry: SubmissionSizeEntry | undefined = root
  for (const name of path.split("/")) {
    entry = entry?.children.find((child) => child.name === name)
  }
  return entry
}

/** Every submitted file under `root`, largest first. */
export function largestFiles(root: SubmissionSizeEntry, count: number): SubmissionSizeEntry[] {
  const files: SubmissionSizeEntry[] = []
  const collect = (entry: SubmissionSizeEntry): void => {
    if (entry.isFolder) {
      entry.children.forEach(collect)
    } else {
      files.push(entry)
    }
  }
  collect(root)
  return files.toSorted((a, b) => b.bytes - a.bytes || a.path.localeCompare(b.path)).slice(0, count)
}
