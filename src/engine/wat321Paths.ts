import { homedir } from "node:os";
import { join } from "node:path";

/** WAT321's own folder. What lies right in it is shared by every window on purpose: the bridge's
 * scripts, the usage caches and their claims. Reset clears it. */
export const WAT321_ROOT = join(homedir(), ".wat321");

/** Codex's mail, the flag files of every workspace and the heartbeats of every backend. The
 * workspace's hash is in each path, since the bridge's server finds them by it. */
export const EPIC_HANDSHAKE_DIR = join(WAT321_ROOT, "epic-handshake");

/** The folders of one workspace, so two windows never race on a file. */
export function workspaceFolders(workspaceId: string): { state: string; bridge: string; openCodeRoutes: string } {
  const state = join(WAT321_ROOT, "clients", workspaceId);
  return {
    state,
    bridge: join(state, "bridge"),
    // The name it had first. Another one would read as lost sessions and settings.
    openCodeRoutes: join(state, "model-bridge"),
  };
}
