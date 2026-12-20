import { existsSync, mkdirSync } from "node:fs";
import type { BridgeWaitMode } from "../../engine/bridgeTypes";
import { clearFlag, setFlag } from "../../engine/fs/flagFile";
import { EPIC_HANDSHAKE_DIR } from "../../engine/wat321Paths";
import { workspaceHash } from "../../engine/workspaceHash";
import { adaptiveFlagPath, fireAndForgetFlagPath } from "../epicHandshakePaths";

/**
 * The bridge's sticky wait mode, kept as per-workspace flag files so a
 * sibling window keeps its own. No flag is `standard` (the MCP tool
 * blocks up to its timeout), the adaptive flag blocks while the turn's
 * heartbeat stays fresh, and the fire-and-forget flag returns at once
 * with the reply landing in the inbox. A per-call argument wins over
 * the flag and travels in the envelope.
 */

export function isAdaptive(workspacePath: string): boolean {
  return existsSync(adaptiveFlagPath(workspaceHash(workspacePath)));
}

/** The sticky mode for this workspace. */
export function currentWaitMode(workspacePath: string): BridgeWaitMode {
  const hash = workspaceHash(workspacePath);
  if (existsSync(fireAndForgetFlagPath(hash))) return "fire-and-forget";
  if (existsSync(adaptiveFlagPath(hash))) return "adaptive";
  return "standard";
}

/** The menu toggles between Adaptive and Fire-and-Forget only.
 * Standard has no menu entry, and a toggle from it lands on Adaptive. */
export function nextWaitMode(current: BridgeWaitMode): BridgeWaitMode {
  return current === "fire-and-forget" ? "adaptive" : "fire-and-forget";
}

export function waitModeLabel(mode: BridgeWaitMode): string {
  switch (mode) {
    case "standard":
      return "STANDARD";
    case "adaptive":
      return "ADAPTIVE";
    case "fire-and-forget":
      return "FIRE & FORGET";
  }
}

/** Clear both flags, then set the one for `mode`. Clearing first means
 * a reader never sees both, and the moment with neither reads as
 * Standard, which is harmless. */
export function applyWaitMode(mode: BridgeWaitMode, workspacePath: string): void {
  const hash = workspaceHash(workspacePath);
  // The first call at activation can come before anything else made
  // the folder, and a flag write into a missing folder fails quietly.
  try {
    if (!existsSync(EPIC_HANDSHAKE_DIR)) {
      mkdirSync(EPIC_HANDSHAKE_DIR, { recursive: true });
    }
  } catch {
    // best-effort
  }
  const ffPath = fireAndForgetFlagPath(hash);
  const adPath = adaptiveFlagPath(hash);
  clearFlag(ffPath);
  clearFlag(adPath);
  if (mode === "fire-and-forget") setFlag(ffPath);
  else if (mode === "adaptive") setFlag(adPath);
}
