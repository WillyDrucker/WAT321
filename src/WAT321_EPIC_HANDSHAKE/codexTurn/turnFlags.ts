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
 * Flag files the dispatcher writes during a Codex turn so the status
 * bar, in another process boundary (extension window vs background
 * dispatcher), can render the right animation without an event channel:
 * `in-flight.<wshash>.flag` from dispatch start until clear,
 * `processing.<wshash>.flag` from Codex's first streaming delta until
 * completion or failure, `returning.<wshash>.flag` written on success
 * and auto-cleared after `RETURNING_FLAG_MS`. The cancel sentinel and the
 * suppress-codex-toast sentinel live here too, documented at their
 * writers below.
 *
 * All flags are per-workspace, so a turn in workspace A never renders
 * workspace B busy on the same machine, and best-effort: a missed write
 * costs a missed animation frame, never a blocked turn.
 */

/** Drop the cancel sentinel for this workspace. The status-bar
 * menu's Cancel action calls this - `runTurnOnce` polls the sentinel
 * every 500ms inside the active turn promise and interrupts Codex
 * on detect. Workspace-scoped so a sibling VS Code instance's turn
 * is never cancelled by a click in this window. */
export function writeCancelFlag(workspacePath: string): void {
  setFlag(cancelFlagPath(workspaceHash(workspacePath)));
}

/** Read-and-delete the cancel sentinel. True means the user asked to
 * stop whatever Codex is running for this workspace right now. Taking
 * the flag is what keeps one click from also stopping the next turn. */
export function consumeCancelFlag(workspacePath: string): boolean {
  const path = cancelFlagPath(workspaceHash(workspacePath));
  if (!existsSync(path)) return false;
  clearFlag(path);
  return true;
}

/** How long a suppress-codex-toast sentinel stays valid after the
 * dispatcher writes it. Codex's transcript flush typically lands within
 * a second or two of `turn/completed`, but a slow write can take longer
 * - 30s covers worst-observed cases without risking suppression of a
 * later, unrelated Codex turn that happens to land in the same window. */
const SUPPRESS_CODEX_TOAST_FRESHNESS_MS = 30_000;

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

/** Drop the suppress-codex-toast sentinel for this workspace. The
 * dispatcher calls this on successful turn completion (and on rollout-
 * recovery resolution) so the toast notifier can suppress the Codex
 * "response complete" toast that arrives moments later from Codex's
 * own transcript watcher - the user already saw the bridge result in
 * Claude and a second toast about the same thing is noise. The
 * sentinel is consume-on-read with a 30s freshness window, so a slow
 * transcript write that lands long after RPC completion still
 * suppresses correctly. */
export function writeSuppressCodexToast(workspacePath: string): void {
  setFlag(suppressCodexToastFlagPath(workspaceHash(workspacePath)));
}

/** Read-and-delete the suppress-codex-toast sentinel for this
 * workspace. Returns true if a fresh sentinel was found (and consumed)
 * - the caller should suppress the imminent Codex toast. Returns false
 * if no sentinel exists or the existing one is older than the
 * freshness window (a stale flag from a long-completed turn must not
 * suppress a later, unrelated Codex toast). */
export function consumeRecentCodexCompletion(workspacePath: string): boolean {
  const path = suppressCodexToastFlagPath(workspaceHash(workspacePath));
  if (!existsSync(path)) return false;
  let fresh = false;
  try {
    const ageMs = Date.now() - statSync(path).mtimeMs;
    fresh = ageMs <= SUPPRESS_CODEX_TOAST_FRESHNESS_MS;
  } catch {
    // best-effort - if stat fails, treat as stale and just delete
  }
  try {
    unlinkSync(path);
  } catch {
    // best-effort
  }
  return fresh;
}

/** Wipe every per-workspace runtime flag the dispatcher writes during
 * a turn. Used by the "Restart Codex Bridge" main-menu action after
 * force-killing the app-server so a stuck-state can be cleared in one
 * pass. Preserves user-data flags (paused, fire-and-forget, adaptive,
 * codex-full-access, late-reply envelopes, thread record) - those
 * represent intentional state, not stale runtime cruft.
 *
 * Per-workspace by design: a sibling VS Code instance's bridge stays
 * untouched. */
export function clearBridgeRuntimeFlags(workspacePath: string): void {
  const hash = workspaceHash(workspacePath);
  clearFlag(inFlightFlagPath(hash));
  clearFlag(processingFlagPath(hash));
  clearFlag(returningFlagPath(hash));
  clearFlag(cancelFlagPath(hash));
  clearFlag(suppressCodexToastFlagPath(hash));
}

/** Write the returning flag and schedule its cleanup after
 * `RETURNING_FLAG_MS`, the walker's stage-5 beat, so the fallback in
 * non-adaptive modes that bypass the walker reads the same. The
 * unref'd timer lets the dispatcher shut down without waiting. */
export function writeReturningFlag(workspacePath: string): void {
  const path = returningFlagPath(workspaceHash(workspacePath));
  setFlag(path);
  const t = setTimeout(() => clearFlag(path), RETURNING_FLAG_MS);
  t.unref?.();
}
