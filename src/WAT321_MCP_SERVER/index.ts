import { existsSync, mkdirSync } from "node:fs";
import * as vscode from "vscode";
import { writeFileAtomic } from "../engine/fs/atomicWrite";
import { SETTING } from "../engine/settingsKeys";
import { bridgeStateDir } from "../engine/wat321Paths";
import { BRIDGE_CONFIG_PATH } from "../shared/bridge/bridgeConfig";

/**
 * Keeps the MCP server's config snapshot current: which targets are
 * enabled and the project name, which the server reads on every call.
 * The snapshot is written on activation and whenever a setting or the
 * workspace folder behind it changes. The installer itself is
 * `installer.ts`.
 */

interface BridgeConfig {
  enabled: {
    codex: boolean;
    opencode: boolean;
    local: boolean;
  };
  /** The workspace folder's name, which labels this workspace's
   * sessions in every menu and reply. */
  projectName: string;
}

/** The current settings as the config snapshot. Each target follows its
 * own switch: Codex follows Epic Handshake, OpenCode follows OpenCode
 * Routes, and Local needs OpenCode Routes and an endpoint. A target
 * whose CLI is missing is still listed, and its dispatch answers with
 * the reason. */
function snapshotConfig(): BridgeConfig {
  const config = vscode.workspace.getConfiguration("wat321");
  const openCodeEnabled = config.get<boolean>(SETTING.enableOpenCode, false);
  const localEndpoint = config.get<string>(SETTING.localEndpoint, "").trim();
  return {
    enabled: {
      codex: config.get<boolean>(SETTING.epicHandshakeEnabled, false),
      opencode: openCodeEnabled,
      local: openCodeEnabled && localEndpoint.length > 0,
    },
    projectName:
      vscode.workspace.workspaceFolders?.[0]?.name?.trim() || "Workspace",
  };
}

/** Write the snapshot. A failed write is not an error: the server reads
 * a missing config as every target disabled. */
function writeBridgeConfig(): void {
  try {
    const dir = bridgeStateDir();
    if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
    writeFileAtomic(BRIDGE_CONFIG_PATH, JSON.stringify(snapshotConfig(), null, 2));
  } catch {
    // best-effort
  }
}

/** Write the snapshot now and keep it current for the life of the
 * extension. */
export function registerBridgeConfigWriter(
  context: vscode.ExtensionContext
): void {
  writeBridgeConfig();
  context.subscriptions.push(
    vscode.workspace.onDidChangeConfiguration((e) => {
      if (
        e.affectsConfiguration(`wat321.${SETTING.epicHandshakeEnabled}`) ||
        e.affectsConfiguration(`wat321.${SETTING.enableOpenCode}`) ||
        e.affectsConfiguration(`wat321.${SETTING.localEndpoint}`)
      ) {
        writeBridgeConfig();
      }
    }),
    // The folder's name is the project name, so a folder change needs a
    // new snapshot.
    vscode.workspace.onDidChangeWorkspaceFolders(() => writeBridgeConfig())
  );
}
