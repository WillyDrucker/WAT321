import { existsSync, statSync, unlinkSync } from "node:fs";
import { RETURNING_FLAG_MS } from "../../engine/bridgeTypes";
import { clearFlag, setFlag } from "../../engine/fs/flagFile";
import {
  cancelFlagPath,
  inFlightFlagPath,
  processingFlagPath,
  returningFlagPath,
  suppressCodexToastFlagPath,
} from "../epicHandshakePaths";
import { workspaceHash } from "../../engine/workspaceHash";

/**
 * Flag files a Codex turn writes so the status bar, which may sit in
 * another window, can follow it with no event channel: in-flight from
 * dispatch to the end, processing from the first streamed delta, and
 * returning for a short beat after a reply. The cancel and the
 * suppress-toast sentinels live here too.
 *
 * Every flag is per workspace, so a turn never shows a sibling window
 * as busy, and best-effort: a missed write costs an animation frame,
 * never a turn.
 */

/** Ask the running turn or compaction in this workspace to stop. */
export function writeCancelFlag(workspacePath: string): void {
  setFlag(cancelFlagPath(workspaceHash(workspacePath)));
}

/** Read-and-delete the cancel sentinel. Taking the flag is what keeps
 * one click from also stopping the next turn. */
export function consumeCancelFlag(workspacePath: string): boolean {
  const path = cancelFlagPath(workspaceHash(workspacePath));
  if (!existsSync(path)) return false;
  clearFlag(path);
  return true;
}

export function writeInFlightFlag(workspacePath: string): void {
  setFlag(inFlightFlagPath(workspaceHash(workspacePath)));
}

export function clearInFlightFlag(workspacePath: string): void {
  clearFlag(inFlightFlagPath(workspaceHash(workspacePath)));
}

export function writeProcessingFlag(workspacePath: string): void {
  setFlag(processingFlagPath(workspaceHash(workspacePath)));
}

export function clearProcessingFlag(workspacePath: string): void {
  clearFlag(processingFlagPath(workspaceHash(workspacePath)));
}

/** How long a suppress-toast sentinel stays valid. Codex's transcript
 * write can trail the reply by a while, and a sentinel kept longer
 * would swallow the toast of a later, unrelated Codex turn. */
const SUPPRESS_CODEX_TOAST_FRESHNESS_MS = 30_000;

/** Mark that the bridge is delivering this Codex reply itself. Codex's
 * own transcript then reports the same turn a moment later, and a
 * second "response complete" toast for it would be noise. */
export function writeSuppressCodexToast(workspacePath: string): void {
  setFlag(suppressCodexToastFlagPath(workspaceHash(workspacePath)));
}

/** Read-and-delete the suppress-toast sentinel. True only for a fresh
 * one, so a flag left by a long-finished turn suppresses nothing. */
export function consumeSuppressCodexToast(workspacePath: string): boolean {
  const path = suppressCodexToastFlagPath(workspaceHash(workspacePath));
  if (!existsSync(path)) return false;
  let fresh = false;
  try {
    const ageMs = Date.now() - statSync(path).mtimeMs;
    fresh = ageMs <= SUPPRESS_CODEX_TOAST_FRESHNESS_MS;
  } catch {
    // best-effort: a flag that cannot be read counts as stale
  }
  try {
    unlinkSync(path);
  } catch {
    // best-effort
  }
  return fresh;
}

/** Clear every runtime flag a turn writes for this workspace, for a
 * bridge restart that has to shake off a stuck state. Leaves what the
 * user chose (pause, wait mode, sandbox, late replies, the thread
 * record), and never touches a sibling window's flags. */
export function clearBridgeRuntimeFlags(workspacePath: string): void {
  const hash = workspaceHash(workspacePath);
  clearFlag(inFlightFlagPath(hash));
  clearFlag(processingFlagPath(hash));
  clearFlag(returningFlagPath(hash));
  clearFlag(cancelFlagPath(hash));
  clearFlag(suppressCodexToastFlagPath(hash));
}

/** Write the returning flag and clear it after `RETURNING_FLAG_MS`,
 * the length of the status bar's final beat. The timer is unref'd so
 * a shutdown never waits on it. */
export function writeReturningFlag(workspacePath: string): void {
  const path = returningFlagPath(workspaceHash(workspacePath));
  setFlag(path);
  const t = setTimeout(() => clearFlag(path), RETURNING_FLAG_MS);
  t.unref?.();
}
