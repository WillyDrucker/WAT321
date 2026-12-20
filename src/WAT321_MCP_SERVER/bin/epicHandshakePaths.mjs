import { join } from "node:path";
import { EPIC_HANDSHAKE_DIR, workspaceId } from "./wat321Paths.mjs";

/**
 * Epic Handshake mailbox and flag paths for THIS workspace. MJS
 * counterpart to `src/WAT321_EPIC_HANDSHAKE/epicHandshakePaths.ts`.
 * Everything keys off the workspace id the installer passes in, never
 * off the working directory, which differs from the extension's folder
 * whenever Claude Code starts this process somewhere else.
 */

export const WORKSPACE_HASH = workspaceId();
/** Envelope metadata only. Routing goes by the workspace folder. */
export const WORKSPACE_PATH = process.env.WAT321_WORKSPACE_PATH || process.cwd();

export const INBOX_CLAUDE_DIR = join(EPIC_HANDSHAKE_DIR, "inbox", "claude", WORKSPACE_HASH);
export const INBOX_CODEX_DIR = join(EPIC_HANDSHAKE_DIR, "inbox", "codex", WORKSPACE_HASH);
export const SENT_CLAUDE_DIR = join(EPIC_HANDSHAKE_DIR, "sent", "claude", WORKSPACE_HASH);

export const PAUSED_FLAG_PATH = join(EPIC_HANDSHAKE_DIR, `paused.${WORKSPACE_HASH}.flag`);
export const FIRE_AND_FORGET_FLAG_PATH = join(
  EPIC_HANDSHAKE_DIR,
  `fire-and-forget.${WORKSPACE_HASH}.flag`
);
export const ADAPTIVE_FLAG_PATH = join(EPIC_HANDSHAKE_DIR, `adaptive.${WORKSPACE_HASH}.flag`);
/** Held while a sync or adaptive wait runs. The extension reads it in
 * `src/WAT321_EPIC_HANDSHAKE/codexTurn/waitStatus.ts`. */
export const WAIT_STATUS_PATH = join(
  EPIC_HANDSHAKE_DIR,
  `wait-status.${WORKSPACE_HASH}.json`
);

export function turnHeartbeatPath(dispatchId) {
  return join(EPIC_HANDSHAKE_DIR, `turn-heartbeat.${dispatchId}.json`);
}

export function returningFlagPath(wsHash) {
  return join(EPIC_HANDSHAKE_DIR, `returning.${wsHash}.flag`);
}
