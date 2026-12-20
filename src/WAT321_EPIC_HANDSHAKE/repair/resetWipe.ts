import { existsSync, readdirSync, rmSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { workspaceHash } from "../../engine/workspaceHash";
import { EPIC_HANDSHAKE_DIR } from "../../engine/wat321Paths";
import {
  inboxClaudeDir,
  inboxCodexDir,
  sentClaudeDir,
  sentCodexDir,
} from "../epicHandshakePaths";
import {
  loadBridgeThreadRecordIfExists,
  saveBridgeThreadRecord,
} from "../codexThread/threadRecord";

/**
 * Wipes one workspace's Epic Handshake state for Reset WAT321: its
 * inbox and sent folders, every flag of its own at the root, and the
 * session's pinned model, effort, and speed. The session record itself
 * stays, since its counter is what keeps a new session's name from
 * colliding with a rollout still on disk. Other workspaces' state and
 * the shared scripts are not touched.
 */
export function wipeWorkspaceEpicHandshakeState(workspacePath: string): void {
  const wsHash = workspaceHash(workspacePath);
  for (const dir of [
    inboxCodexDir(wsHash),
    inboxClaudeDir(wsHash),
    sentCodexDir(wsHash),
    sentClaudeDir(wsHash),
  ]) {
    try {
      if (existsSync(dir)) rmSync(dir, { recursive: true, force: true });
    } catch {
      // best-effort
    }
  }

  if (!existsSync(EPIC_HANDSHAKE_DIR)) return;
  let entries: string[];
  try {
    entries = readdirSync(EPIC_HANDSHAKE_DIR);
  } catch {
    return;
  }
  const suffix = `.${wsHash}.flag`;
  for (const name of entries) {
    if (!name.endsWith(suffix)) continue;
    try {
      unlinkSync(join(EPIC_HANDSHAKE_DIR, name));
    } catch {
      // best-effort
    }
  }

  try {
    const record = loadBridgeThreadRecordIfExists(workspacePath);
    if (record !== null) {
      // Reset keeps the thread alive, so `pinResolved` is what marks a
      // null pin as "Codex's recommendation". Without it the cleared
      // model would be read back from the live thread's rollout.
      saveBridgeThreadRecord({
        ...record,
        model: null,
        effort: null,
        serviceTier: null,
        pinResolved: true,
      });
    }
  } catch {
    // best-effort
  }
}
