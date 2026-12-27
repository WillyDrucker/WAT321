import { readFileSync } from "node:fs";
import { clearFlag, setFlag } from "../../engine/fs/flagFile";
import { workspaceHash } from "../../engine/workspaceHash";
import { waitModeFlashFlagPath } from "../epicHandshakePaths";

/**
 * Shows for a moment that the way of waiting changed. The time is in a file, so it's only the window of this
 * project that shows it.
 */

const WAIT_MODE_FLASH_MS = 2500;

export function startWaitModeFlash(workspacePath: string): void {
  setFlag(waitModeFlashFlagPath(workspaceHash(workspacePath)));
}

/** An old one is deleted here, so it can't show later. */
export function isWaitModeFlashActive(
  now: number,
  wsHash: string | null
): boolean {
  if (wsHash === null) return false;
  const path = waitModeFlashFlagPath(wsHash);
  let startedAt: number;
  try {
    startedAt = new Date(readFileSync(path, "utf8").trim()).getTime();
  } catch {
    return false;
  }
  if (Number.isFinite(startedAt) && now - startedAt < WAIT_MODE_FLASH_MS) {
    return true;
  }
  clearFlag(path);
  return false;
}
