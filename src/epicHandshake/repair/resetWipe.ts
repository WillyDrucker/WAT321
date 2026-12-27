import { readdirSync } from "node:fs";
import { join } from "node:path";
import { removeFile, removeFolder } from "../../engine/fs/remove";
import { mailFolders } from "../../engine/mailbox/mailFolders";
import { EPIC_HANDSHAKE_DIR } from "../../engine/wat321Paths";
import { workspaceHash } from "../../engine/workspaceHash";
import { loadBridgeThreadRecordIfExists, NO_PICKS, saveBridgeThreadRecord } from "../codexThread/threadRecord";

/**
 * What Reset WAT321 deletes of this project's bridge: its mail, its flags and what was picked. The record
 * itself stays, since its number keeps a new session from taking the name of an old one.
 */
export function wipeWorkspaceEpicHandshakeState(workspacePath: string): void {
  const wsHash = workspaceHash(workspacePath);
  const { prompts, replies, delivered } = mailFolders("codex", wsHash);
  for (const folder of [prompts, replies, delivered]) removeFolder(folder);
  for (const name of namesIn(EPIC_HANDSHAKE_DIR)) {
    if (name.endsWith(`.${wsHash}.flag`)) removeFile(join(EPIC_HANDSHAKE_DIR, name));
  }
  try {
    const record = loadBridgeThreadRecordIfExists(workspacePath);
    if (record !== null) saveBridgeThreadRecord({ ...record, ...NO_PICKS });
  } catch {
    // One that can't be read has no picks to take back.
  }
}

function namesIn(folder: string): string[] {
  try {
    return readdirSync(folder);
  } catch {
    return [];
  }
}
