import { downloadAndUnzipVSCode } from "@vscode/test-electron"

import { VSCODE_TEST_VERSION } from "../config"

/**
 * Downloads the VS Code build the tests launch, before any test. On a fresh CI runner the
 * download otherwise lands inside the first test's timeout, and took 30 s of it on macOS.
 */
export default async function downloadVSCode(): Promise<void> {
  await downloadAndUnzipVSCode(VSCODE_TEST_VERSION)
}
