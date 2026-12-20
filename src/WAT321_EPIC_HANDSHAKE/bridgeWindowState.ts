import { existsSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import * as vscode from "vscode";
import { clearFlag, setFlag } from "../engine/fs/flagFile";
import { workspaceHash } from "../engine/workspaceHash";
import {
  inboxCodexDir,
  inFlightFlagPath,
  pausedFlagPath,
  processingFlagPath,
} from "./epicHandshakePaths";

/**
 * The bridge's state in this window, as the status bar, the menus, the
 * stage coordinator, and the session commands all ask for it: the
 * workspace, whether the bridge is paused, and whether a turn is
 * running or queued.
 */

/** How old a turn's flag or queued prompt may be and still count. The
 * running turn restamps its in-flight flag well inside this window, so
 * only what a crash left behind ages out. Without the cut, a leftover
 * flag would keep the window busy for good. */
const STALE_BRIDGE_STATE_MS = 5 * 60_000;

/** The file's mtime, or 0 when it cannot be read, which reads as stale. */
function mtimeMs(path: string): number {
  try {
    return statSync(path).mtimeMs;
  } catch {
    return 0;
  }
}

function isFlagFresh(path: string): boolean {
  if (!existsSync(path)) return false;
  return Date.now() - mtimeMs(path) < STALE_BRIDGE_STATE_MS;
}

/** This window's workspace folder, or null when none is open. */
export function currentWorkspacePath(): string | null {
  return vscode.workspace.workspaceFolders?.[0]?.uri.fsPath ?? null;
}

function currentPausedFlag(): string | null {
  const ws = currentWorkspacePath();
  return ws === null ? null : pausedFlagPath(workspaceHash(ws));
}

export function isPaused(): boolean {
  const path = currentPausedFlag();
  return path !== null && existsSync(path);
}

/** Pause or resume this workspace's bridge. The flag outlives a
 * restart, and a sibling window keeps its own. */
export function setPaused(paused: boolean): void {
  const path = currentPausedFlag();
  if (path === null) return;
  if (paused) setFlag(path);
  else clearFlag(path);
}

/** A fresh prompt is waiting in this workspace's Codex inbox. */
function hasPendingPrompt(workspacePath: string): boolean {
  const dir = inboxCodexDir(workspaceHash(workspacePath));
  try {
    if (!existsSync(dir)) return false;
    const cutoff = Date.now() - STALE_BRIDGE_STATE_MS;
    for (const f of readdirSync(dir)) {
      if (!f.endsWith(".md")) continue;
      if (mtimeMs(join(dir, f)) >= cutoff) return true;
    }
    return false;
  } catch {
    return false;
  }
}

/** Whether a turn is running or queued for this workspace: the one
 * answer the refresh loop, the menu rows, and the session commands all
 * use. The returning flag does not count, since the turn is over by
 * then, and flags are per workspace, so a sibling window's turn never
 * shows here. */
export function isBridgeBusy(workspacePath: string | null): boolean {
  if (!workspacePath) return false;
  const hash = workspaceHash(workspacePath);
  return (
    isFlagFresh(inFlightFlagPath(hash)) ||
    isFlagFresh(processingFlagPath(hash)) ||
    hasPendingPrompt(workspacePath)
  );
}

/** The one toast for an action refused because a turn holds the
 * session. */
export function showLockedMidTurnToast(): void {
  void vscode.window.showInformationMessage(
    "Epic Handshake: this action is locked while a bridge turn is in flight. Wait for the turn to finish, or use Cancel / Restart Epic Handshake Bridge if the turn is stuck."
  );
}

/** True, with the locked toast shown, while a turn holds the session.
 * Asked before a confirmation and again after it, since a turn can
 * start while the dialog is open. */
export function refusedMidTurn(): boolean {
  if (!isBridgeBusy(currentWorkspacePath())) return false;
  showLockedMidTurnToast();
  return true;
}
