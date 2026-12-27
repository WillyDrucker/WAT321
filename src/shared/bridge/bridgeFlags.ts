import { existsSync } from "node:fs";
import { join } from "node:path";
import type { BridgeWaitMode } from "../../engine/bridgeTypes";
import { clearFlag, setFlag } from "../../engine/fs/flagFile";
import { EPIC_HANDSHAKE_DIR } from "../../engine/wat321Paths";

/**
 * What the user picked for a workspace's bridge on the status bar: whether it's paused, and how a call
 * waits that doesn't say so itself. Each is a file that's there or not, so the bridge's server sees it too.
 */

const flagPath = (name: string, workspaceId: string): string => join(EPIC_HANDSHAKE_DIR, `${name}.${workspaceId}.flag`);

export function isBridgePaused(workspaceId: string): boolean {
  return existsSync(flagPath("paused", workspaceId));
}

export function setBridgePaused(workspaceId: string, isPaused: boolean): void {
  const path = flagPath("paused", workspaceId);
  if (isPaused) setFlag(path);
  else clearFlag(path);
}

/** Without a flag a call waits up to its timeout. */
export function pickedWaitMode(workspaceId: string): BridgeWaitMode {
  if (existsSync(flagPath("fire-and-forget", workspaceId))) return "fire-and-forget";
  return existsSync(flagPath("adaptive", workspaceId)) ? "adaptive" : "standard";
}

/** Clears the other flag first, so nobody ever sees two. */
export function pickWaitMode(workspaceId: string, mode: BridgeWaitMode): void {
  for (const other of ["fire-and-forget", "adaptive"] as const) if (other !== mode) clearFlag(flagPath(other, workspaceId));
  if (mode !== "standard") setFlag(flagPath(mode, workspaceId));
}
