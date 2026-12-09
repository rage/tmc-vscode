import * as fs from "fs"
import { join } from "node:path"

/** The folder of the exercise named `name` under `root`, at any depth. */
export function exerciseFolder(root: string, name: string): string | undefined {
  for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
    if (!entry.isDirectory()) {
      continue
    }
    const entryPath = join(root, entry.name)
    const found = entry.name === name ? entryPath : exerciseFolder(entryPath, name)
    if (found) {
      return found
    }
  }
  return undefined
}
