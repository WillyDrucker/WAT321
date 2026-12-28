import { join } from "node:path";
import * as vscode from "vscode";
import { applicationScopedSettingKeys, folderScopedSettingKeys } from "../engine/extensionManifest";
import { removeFile, removeFolder } from "../engine/fs/remove";
import { SETTING } from "../engine/settingsKeys";
import { clientStateDir } from "../engine/openWorkspace";
import { WAT321_ROOT } from "../engine/wat321Paths";
import { sharedUsageFile } from "../usage/service/sharedUsage";
import { removeMisplacedSettings } from "./misplacedSettings";
import { CODEX_MODEL_CATALOG_FILENAME } from "../shared/providers/codex/modelCatalogStore";
import { CODEX_UNLISTED_PINS_FILENAME } from "../shared/providers/codex/unlistedModelPins";

/**
 * Reset WAT321: every setting back to its default at every scope, and this window's stored state and
 * the shared caches removed. The command palette and a checkbox on the Settings page start it.
 */

/** Clears what a file wipe can't reach: counters in running services, the bridge's entry in Claude's
 * settings, and what VS Code keeps for the extension. */
type OnResetCallback = () => void | Promise<void>;

const CONFIRM_LABEL = "Reset WAT321";

/** What every window shares and Reset removes. The bridge's scripts beside them stay, since other
 * windows' servers run from there. */
const SHARED_CACHES = [
  sharedUsageFile("claude"),
  sharedUsageFile("codex"),
  CODEX_MODEL_CATALOG_FILENAME,
  CODEX_UNLISTED_PINS_FILENAME,
];

export function registerResetCommand(context: vscode.ExtensionContext, onReset: OnResetCallback): void {
  context.subscriptions.push(
    vscode.commands.registerCommand("wat321.clearAllSettings", () => resetWat321(onReset)),
    vscode.workspace.onDidChangeConfiguration((event) => {
      if (!event.affectsConfiguration(`wat321.${SETTING.clearAllData}`)) return;
      const ticked = vscode.workspace.getConfiguration("wat321").get<boolean>(SETTING.clearAllData, false);
      if (ticked) void resetWat321(onReset);
    })
  );
}

async function resetWat321(onReset: OnResetCallback): Promise<void> {
  const resisted = new Set<string>();
  // First, or a `true` left behind keeps the checkbox from firing again.
  await updateAtEveryScope(SETTING.clearAllData, false, resisted);

  const choice = await vscode.window.showWarningMessage(
    "This will reset all WAT321 settings to defaults and clear the data stored for this project. Your other projects keep theirs. If any WAT321 tool appears unresponsive, this will reset every tool back to a known-good state. Continue?",
    CONFIRM_LABEL,
    "Cancel"
  );
  if (choice !== CONFIRM_LABEL) return;

  // Before the other settings, so a copy in a workspace can't override them.
  for (const problem of removeMisplacedSettings()) resisted.add(problem);
  try {
    await onReset();
  } catch {
    // a failing hook must not stop the reset
  }
  await Promise.all(
    Object.values(SETTING)
      .filter((key) => key !== SETTING.clearAllData)
      // The bridge is written off and not cleared, so it takes a fresh yes whatever its default becomes.
      .map((key) => updateAtEveryScope(key, key === SETTING.epicHandshakeEnabled ? false : undefined, resisted))
  );
  removeFolder(clientStateDir());
  for (const name of SHARED_CACHES) removeFile(join(WAT321_ROOT, name));

  if (resisted.size === 0) {
    void vscode.window.showInformationMessage("WAT321 settings cleared. All defaults restored.");
    return;
  }
  void vscode.window.showWarningMessage(
    `WAT321 settings cleared, except where the change was refused: ${[...resisted].join(", ")}. The old values there still apply.`
  );
}

/** One place a setting can be written, and how to name it if it refuses. */
interface SettingScope {
  config: vscode.WorkspaceConfiguration;
  target: vscode.ConfigurationTarget;
  label: string;
  /** The value held there now. */
  held: unknown;
}

/** Every scope VS Code lets `key` take. It refuses the others, so a value misplaced there is
 * `removeMisplacedSettings`' to take out. */
function scopesFor(key: string): SettingScope[] {
  const fullKey = `wat321.${key}`;
  const config = vscode.workspace.getConfiguration("wat321");
  const values = config.inspect(key);
  const { Global, Workspace, WorkspaceFolder } = vscode.ConfigurationTarget;
  const scopes: SettingScope[] = [{ config, target: Global, label: "the user settings", held: values?.globalValue }];

  const folders = vscode.workspace.workspaceFolders ?? [];
  // A saved workspace can have settings and no folder.
  const hasWorkspace = folders.length > 0 || vscode.workspace.workspaceFile !== undefined;
  if (!hasWorkspace || applicationScopedSettingKeys().includes(fullKey)) return scopes;
  scopes.push({ config, target: Workspace, label: "the workspace settings", held: values?.workspaceValue });

  if (!folderScopedSettingKeys().includes(fullKey)) return scopes;
  for (const folder of folders) {
    // A folder's value is only reachable through the folder's own configuration.
    const own = vscode.workspace.getConfiguration("wat321", folder.uri);
    const held = own.inspect(key)?.workspaceFolderValue;
    scopes.push({ config: own, target: WorkspaceFolder, label: `the folder settings of "${folder.name}"`, held });
  }
  return scopes;
}

/** Writes a key at every scope it can take, and clears it only where a value is held. The label of a
 * scope that refuses, such as a read-only file, goes into `resisted`. */
async function updateAtEveryScope(key: string, value: unknown, resisted: Set<string>): Promise<void> {
  const scopes = scopesFor(key).filter((scope) => value !== undefined || scope.held !== undefined);
  await Promise.all(
    scopes.map(async ({ config, target, label }) => {
      try {
        await config.update(key, value, target);
      } catch {
        resisted.add(label);
      }
    })
  );
}
