import { existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import type * as vscode from "vscode";
import { atomicCopy } from "../engine/fs/atomicCopy";
import { BIN_DIR } from "./epicHandshakePaths";

/**
 * Extracts `stage-clipboard.mjs` into `~/.wat321/epic-handshake/bin/`,
 * where Claude runs it by absolute path to stage a clipboard image for
 * a bridge prompt. It runs on every bridge start, so an upgrade replaces
 * the copy an earlier version left.
 */

const HELPER_SCRIPT_NAME = "stage-clipboard.mjs";

export function extractStageClipboardScript(
  context: vscode.ExtensionContext
): void {
  if (!existsSync(BIN_DIR)) mkdirSync(BIN_DIR, { recursive: true });
  // `out/` on an installed build, `src/` when running from source.
  const candidates = [
    join(context.extensionPath, "out", "WAT321_EPIC_HANDSHAKE", "bin", HELPER_SCRIPT_NAME),
    join(context.extensionPath, "src", "WAT321_EPIC_HANDSHAKE", "bin", HELPER_SCRIPT_NAME),
  ];
  const source = candidates.find((c) => existsSync(c));
  if (source === undefined) return;
  atomicCopy(source, join(BIN_DIR, HELPER_SCRIPT_NAME));
}
