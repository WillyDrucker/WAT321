import { existsSync } from "node:fs";
import { clearFlag, setFlag } from "../../engine/fs/flagFile";
import {
  codexSandboxFlagPath,
  codexSandboxTouchedFlagPath,
} from "../epicHandshakePaths";

/**
 * The workspace's sandbox choice for Codex turns, kept as a flag file.
 * It belongs to the workspace, not the session: it is a safety posture
 * for a folder, so two windows never share one. Each `turn/start` reads
 * it and names the policy, so a change applies to the next prompt with
 * no thread reset. A flag that cannot be read means read-only, the safe
 * side.
 */

export type CodexSandboxState = "full-access" | "read-only";

export function readCodexSandboxOverride(wsHash: string): CodexSandboxState {
  return existsSync(codexSandboxFlagPath(wsHash)) ? "full-access" : "read-only";
}

export function writeCodexSandboxOverride(
  wsHash: string,
  state: CodexSandboxState
): void {
  const path = codexSandboxFlagPath(wsHash);
  if (state === "full-access") setFlag(path);
  else clearFlag(path);
  // Written once and never removed short of a reset: from here on the
  // picker shows read-only as the user's choice, not as the default.
  const touched = codexSandboxTouchedFlagPath(wsHash);
  if (!existsSync(touched)) setFlag(touched);
}

/** True once the user has picked a sandbox for this workspace, either
 * way. */
export function sandboxHasBeenTouched(wsHash: string): boolean {
  return existsSync(codexSandboxTouchedFlagPath(wsHash));
}
