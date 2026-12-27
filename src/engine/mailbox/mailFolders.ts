import { join } from "node:path";
import type { BridgeTarget } from "../bridgeTypes";
import { EPIC_HANDSHAKE_DIR, workspaceFolders } from "../wat321Paths";

/** Where the mail between Claude and one backend lies, for one workspace. */
export interface MailFolders {
  /** Prompts waiting for the backend. */
  prompts: string;
  /** Replies waiting for Claude. */
  replies: string;
  /** Replies that were delivered. */
  delivered: string;
}

export const BRIDGE_TARGETS: readonly BridgeTarget[] = ["codex", "opencode", "local"];

/** FRICTION: servers and windows of other versions look for their mail in these places, so neither
 * layout can take on the other's. */
export function mailFolders(target: BridgeTarget, workspaceId: string): MailFolders {
  if (target === "codex") {
    const box = (folder: string, agent: string) => join(EPIC_HANDSHAKE_DIR, folder, agent, workspaceId);
    return { prompts: box("inbox", "codex"), replies: box("inbox", "claude"), delivered: box("sent", "claude") };
  }
  const box = (folder: string) => join(workspaceFolders(workspaceId).bridge, folder, target);
  return { prompts: box("dispatch"), replies: box("inbox"), delivered: box("sent") };
}
