import { existsSync, statSync } from "node:fs";
import { clearFlag, setFlag } from "../../engine/fs/flagFile";
import { removeFile } from "../../engine/fs/remove";
import { returningFlagPath } from "../../engine/mailbox/returningFlag";
import {
  cancelFlagPath,
  inFlightFlagPath,
  processingFlagPath,
  suppressCodexToastFlagPath,
  waitModeFlashFlagPath,
} from "../epicHandshakePaths";
import { workspaceHash } from "../../engine/workspaceHash";

/**
 * The files by which a turn tells other windows about itself. Each is only for show, so one that can't be
 * written costs nothing.
 */

export function writeCancelFlag(workspacePath: string): void {
  setFlag(cancelFlagPath(workspaceHash(workspacePath)));
}

/** True once for each cancel, so it can't stop the next turn too. */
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

/** How long Codex may take to tell of its turn. Any longer, and this would hide another turn's notification. */
const SUPPRESS_CODEX_TOAST_FRESHNESS_MS = 30_000;

/** The bridge delivers this answer, and Codex tells of the same turn a moment later. */
export function writeSuppressCodexToast(workspacePath: string): void {
  setFlag(suppressCodexToastFlagPath(workspaceHash(workspacePath)));
}

/** True once, and only for a turn that has just ended. */
export function consumeSuppressCodexToast(workspacePath: string): boolean {
  const path = suppressCodexToastFlagPath(workspaceHash(workspacePath));
  if (!existsSync(path)) return false;
  let fresh = false;
  try {
    const ageMs = Date.now() - statSync(path).mtimeMs;
    fresh = ageMs <= SUPPRESS_CODEX_TOAST_FRESHNESS_MS;
  } catch {
    // It counts as old.
  }
  removeFile(path);
  return fresh;
}

/** For a window that opens and for a restart, since one that closed in the middle of a turn leaves them. What
 * the user picked and the replies stay. */
export function clearBridgeRuntimeFlags(workspacePath: string): void {
  const hash = workspaceHash(workspacePath);
  clearFlag(inFlightFlagPath(hash));
  clearFlag(processingFlagPath(hash));
  clearFlag(returningFlagPath(hash));
  clearFlag(cancelFlagPath(hash));
  clearFlag(suppressCodexToastFlagPath(hash));
  clearFlag(waitModeFlashFlagPath(hash));
}
