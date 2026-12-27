import { existsSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import * as vscode from "vscode";
import { openWorkspaceId, openWorkspacePath } from "../engine/openWorkspace";
import { mailFolders } from "../engine/mailbox/mailFolders";
import { workspaceHash } from "../engine/workspaceHash";
import { isBridgePaused, setBridgePaused } from "../shared/bridge/bridgeFlags";
import { inFlightFlagPath, processingFlagPath } from "./epicHandshakePaths";

/** What goes on in this window's project: whether the bridge is paused, and whether a turn runs or waits. */

/** After this long a flag or a prompt counts as left behind by a crash. A running turn renews its flag much
 * sooner. */
const STALE_BRIDGE_STATE_MS = 5 * 60_000;

/** Zero for a file that's gone, which counts as old. */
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

export function isPaused(): boolean {
  return isBridgePaused(openWorkspaceId());
}

export function setPaused(paused: boolean): void {
  setBridgePaused(openWorkspaceId(), paused);
}

function hasPendingPrompt(workspacePath: string): boolean {
  const { prompts } = mailFolders("codex", workspaceHash(workspacePath));
  const cutoff = Date.now() - STALE_BRIDGE_STATE_MS;
  try {
    return readdirSync(prompts).some((name) => name.endsWith(".md") && mtimeMs(join(prompts, name)) >= cutoff);
  } catch {
    return false;
  }
}

/** True from the moment a prompt waits until its turn ends. Everything that shows or locks something asks
 * here. */
export function isBridgeBusy(workspacePath: string | null): boolean {
  if (!workspacePath) return false;
  const hash = workspaceHash(workspacePath);
  return (
    isFlagFresh(inFlightFlagPath(hash)) ||
    isFlagFresh(processingFlagPath(hash)) ||
    hasPendingPrompt(workspacePath)
  );
}

export function showLockedMidTurnToast(): void {
  void vscode.window.showInformationMessage(
    "Epic Handshake: this action is locked while a bridge turn is in flight. Wait for the turn to finish, or use Cancel / Restart Epic Handshake Bridge if the turn is stuck."
  );
}

/** Says so when it's true. Whoever asks the user something looks before and after, since a turn can start
 * while the question is open. */
export function refusedMidTurn(): boolean {
  if (!isBridgeBusy(openWorkspacePath())) return false;
  showLockedMidTurnToast();
  return true;
}
