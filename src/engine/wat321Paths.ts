import { homedir } from "node:os";
import { join } from "node:path";
import * as vscode from "vscode";
import { workspaceHash } from "./workspaceHash";

/**
 * Where WAT321 keeps its state. Two windows sharing one file would race,
 * so everything a window owns lives under `~/.wat321/clients/<wsId>/`.
 * What stays at the root is shared on purpose: the bridge scripts, the
 * Epic Handshake mailbox, and the usage caches.
 */

/** WAT321's own state lives under this root: caches, claims, sentinels,
 * and per-client folders. Reset WAT321 clears it. */
export const WAT321_ROOT = join(homedir(), ".wat321");
const CLIENTS_ROOT = join(WAT321_ROOT, "clients");
/** The Codex mailbox, every per-workspace flag file, and the per-turn
 * heartbeats of every backend. Partitioned by workspace hash inside and
 * not by client folder, because the MCP runtime and the extension both
 * address it by hash. */
export const EPIC_HANDSHAKE_DIR = join(WAT321_ROOT, "epic-handshake");

/** The open workspace's hash, or "default" with no folder open. The MCP
 * runtime is handed the same id as `WAT321_WORKSPACE_ID`. Read on every
 * call, since the first folder can change while the window stays open. */
export function workspaceId(): string {
  const folder = vscode.workspace.workspaceFolders?.[0];
  if (!folder) return "default";
  return workspaceHash(folder.uri.fsPath);
}

/** This window's own folder, `~/.wat321/clients/<wsId>/`. */
export function clientStateDir(): string {
  return join(CLIENTS_ROOT, workspaceId());
}

export function bridgeStateDir(): string {
  return join(clientStateDir(), "bridge");
}

/** The OpenCode Routes state folder. The on-disk name stays
 * `model-bridge/`: a rename would read as lost sessions and config to
 * an existing install. */
export function openCodeRoutesStateDir(): string {
  return join(clientStateDir(), "model-bridge");
}
