import { existsSync, mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

/**
 * Path roots for the bridge runtime. MJS counterpart to
 * `src/engine/wat321Paths.ts`, which this separate process cannot
 * import. The installer passes `WAT321_WORKSPACE_ID` in the MCP entry's
 * environment, so both processes name the same per-workspace files.
 */

const WAT321_ROOT = join(homedir(), ".wat321");
const CLIENTS_ROOT = join(WAT321_ROOT, "clients");
/** Epic Handshake mailbox root shared by every workspace. Per-
 * workspace partitioning happens one level down. */
export const EPIC_HANDSHAKE_DIR = join(WAT321_ROOT, "epic-handshake");

/** "default" is what a window with no folder open is installed with. */
export function workspaceId() {
  const id = process.env.WAT321_WORKSPACE_ID;
  if (typeof id === "string" && id.length > 0) return id;
  return "default";
}

function clientStateDir() {
  return join(CLIENTS_ROOT, workspaceId());
}

export function bridgeStateDir() {
  return join(clientStateDir(), "bridge");
}

export function openCodeRoutesStateDir() {
  return join(clientStateDir(), "model-bridge");
}

export function ensureDir(path) {
  if (!existsSync(path)) mkdirSync(path, { recursive: true });
}
