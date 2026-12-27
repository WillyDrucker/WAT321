import { join } from "node:path";
import type { BridgeTarget } from "../../engine/bridgeTypes";
import { objectIn, readJsonObject, textIn } from "../../engine/json";
import { workspaceFolders } from "../../engine/wat321Paths";
import type { SessionTarget } from "./sessionAliases";

/** What the bridge's server knows of the settings. A window writes the file, and the server reads it on
 * each call. */
export interface ServerSettings {
  /** The backends Claude is offered. */
  enabled: Record<BridgeTarget, boolean>;
  /** The open folder's name, which labels the workspace's sessions everywhere. */
  projectName: string;
}

export const UNNAMED_PROJECT = "Workspace";

export function serverSettingsPath(workspaceId: string): string {
  return join(workspaceFolders(workspaceId).bridge, "config.json");
}

/** Without the file no backend is on. */
export function readServerSettings(workspaceId: string): ServerSettings {
  const file = readJsonObject(serverSettingsPath(workspaceId));
  const enabled = objectIn(file, "enabled");
  return {
    enabled: { codex: enabled?.codex === true, opencode: enabled?.opencode === true, local: enabled?.local === true },
    projectName: textIn(file, "projectName")?.trim() || UNNAMED_PROJECT,
  };
}

/** What a session is called wherever somebody reads it. Its alias alone, such as S2, is what calls use. */
export function sessionDisplayName(workspaceId: string, target: SessionTarget, alias: string): string {
  const { projectName } = readServerSettings(workspaceId);
  return `${projectName} Epic Handshake Claude-to-${target === "local" ? "Local" : "OpenCode"} ${alias}`;
}
