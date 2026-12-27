import { mkdirSync } from "node:fs";
import { join } from "node:path";
import type * as vscode from "vscode";
import { atomicCopy } from "../../engine/fs/atomicCopy";
import { BIN_DIR } from "../epicHandshakePaths";

/** Puts the script where Claude runs it. Every start of the bridge does it again, so an update brings its own. */
export function installStageClipboardScript(context: vscode.ExtensionContext): void {
  const script = "stage-clipboard.mjs";
  mkdirSync(BIN_DIR, { recursive: true });
  atomicCopy(join(context.extensionPath, "dist", script), join(BIN_DIR, script));
}
