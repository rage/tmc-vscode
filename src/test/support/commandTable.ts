import * as fs from "fs"
import * as path from "path"

import type * as vscode from "vscode"

import type Dialog from "../../api/dialog"
import { CommandTable, manifestCommandsOf } from "../../init/commandTable"

/** The extension's package.json. */
export function manifest(): unknown {
  return JSON.parse(fs.readFileSync(path.join(__dirname, "..", "..", "..", "package.json"), "utf8"))
}

/** A table of every manifest command, as activation creates it. */
export function commandTableFor(
  context: Pick<vscode.ExtensionContext, "subscriptions">,
  dialog: Dialog,
): CommandTable {
  return new CommandTable(context, dialog, manifestCommandsOf(manifest()))
}
