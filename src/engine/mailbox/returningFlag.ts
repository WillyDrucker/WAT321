import { join } from "node:path";
import { RETURNING_FLAG_MS } from "../bridgeTypes";
import { clearFlag, setFlag } from "../fs/flagFile";
import { EPIC_HANDSHAKE_DIR } from "../wat321Paths";

/** There for a moment after a reply, so the status bar of every window on the workspace plays its last
 * beat, the way back. */
export function returningFlagPath(workspaceId: string): string {
  return join(EPIC_HANDSHAKE_DIR, `returning.${workspaceId}.flag`);
}

export function raiseReturningFlag(workspaceId: string): void {
  const path = returningFlagPath(workspaceId);
  setFlag(path);
  setTimeout(() => clearFlag(path), RETURNING_FLAG_MS).unref();
}
