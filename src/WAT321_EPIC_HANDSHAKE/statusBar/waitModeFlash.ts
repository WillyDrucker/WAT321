import { readFileSync } from "node:fs";
import { clearFlag, setFlag } from "../../engine/fs/flagFile";
import { workspaceHash } from "../../engine/workspaceHash";
import { waitModeFlashFlagPath } from "../epicHandshakePaths";

/**
 * The brief status-bar flash that confirms a wait-mode toggle. The
 * toggle stamps a per-workspace flag and the refresh loop shows the
 * flash while the stamp is fresh, so only the window that toggled
 * flashes.
 */

const WAIT_MODE_FLASH_MS = 2500;

/** Start the flash for this workspace. */
export function startWaitModeFlash(workspacePath: string): void {
  setFlag(waitModeFlashFlagPath(workspaceHash(workspacePath)));
}

/** Whether the flash is showing. An expired or unreadable stamp is
 * removed here, so a leftover flag never flashes a later session. */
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
