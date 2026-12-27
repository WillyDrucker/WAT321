import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import * as vscode from "vscode";
import { writeFileAtomic } from "../engine/fs/atomicWrite";
import { openWorkspaceId } from "../engine/openWorkspace";
import { SETTING } from "../engine/settingsKeys";
import { serverSettingsPath, UNNAMED_PROJECT, type ServerSettings } from "../shared/bridge/serverSettings";

/**
 * What the bridge's server has to know of the settings: the backends that are on, and the project's name,
 * which labels its sessions. The server reads the file on each call, so a change counts from the next one.
 */

const READ_FROM = [SETTING.epicHandshakeEnabled, SETTING.enableOpenCode, SETTING.localEndpoint];

/** Writes the file now, and again whenever a setting or the folder behind it changes. */
export function keepServerSettingsCurrent(context: vscode.ExtensionContext): void {
  write();
  context.subscriptions.push(
    vscode.workspace.onDidChangeConfiguration((change) => {
      if (READ_FROM.some((setting) => change.affectsConfiguration(`wat321.${setting}`))) write();
    }),
    vscode.workspace.onDidChangeWorkspaceFolders(write)
  );
}

/** Without the file the server offers no backend, so a failed write needs no error. */
function write(): void {
  const config = vscode.workspace.getConfiguration("wat321");
  const openCode = config.get<boolean>(SETTING.enableOpenCode, false);
  const settings: ServerSettings = {
    // A backend whose CLI is missing is offered too, and a call to it says so.
    enabled: {
      codex: config.get<boolean>(SETTING.epicHandshakeEnabled, false),
      opencode: openCode,
      local: openCode && config.get<string>(SETTING.localEndpoint, "").trim() !== "",
    },
    projectName: vscode.workspace.workspaceFolders?.[0]?.name.trim() || UNNAMED_PROJECT,
  };
  const path = serverSettingsPath(openWorkspaceId());
  try {
    mkdirSync(dirname(path), { recursive: true });
  } catch {
    return;
  }
  writeFileAtomic(path, JSON.stringify(settings, null, 2));
}
