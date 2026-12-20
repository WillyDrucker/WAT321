import { rmSync } from "node:fs";
import { join } from "node:path";
import * as vscode from "vscode";
import { applicationScopedSettingKeys, folderScopedSettingKeys } from "../engine/extensionManifest";
import { SETTING } from "../engine/settingsKeys";
import { clientStateDir, WAT321_ROOT } from "../engine/wat321Paths";
import { CLAUDE_USAGE_CACHE_FILENAME } from "./claudeUsage/claudeUsageService";
import { CODEX_USAGE_CACHE_FILENAME } from "./codexUsage/codexUsageService";
import { CODEX_MODEL_CATALOG_FILENAME } from "./providers/codex/modelCatalogStore";
import { CODEX_UNLISTED_PINS_FILENAME } from "./providers/codex/unlistedModelPins";
import { healStaleApplicationScopeKeys } from "./workspaceScopeHeal";

/**
 * Reset WAT321: every setting back to its default at every scope, and
 * this window's stored state and the shared caches removed. It runs
 * from the command palette and from the checkbox on the Settings page.
 */

/** Runs after the user confirms and before any setting is written or
 * any file removed, and is awaited. It clears what a file wipe cannot
 * reach: counters in running services, the bridge's entry in Claude's
 * settings, and state VS Code keeps for the extension. */
type OnResetCallback = () => void | Promise<void>;

const CONFIRM_LABEL = "Clear Everything";

/** One place a setting is written: the configuration to write through
 * and the target, with how to name it if it refuses. A folder's own
 * configuration is scoped to that folder, which its target needs. */
interface SettingScope {
  config: vscode.WorkspaceConfiguration;
  target: vscode.ConfigurationTarget;
  label: string;
  /** The value this scope holds now, from `inspect`. */
  held: unknown;
}

/** Every scope VS Code lets `key` take: the user settings always, and
 * with a folder open the workspace unless the key is application-scoped
 * and each folder, through its own scope, when its scope allows folders.
 * Constraint: VS Code refuses any other scope, and ignores a value left
 * there, which for an application key the heal removes from the file. */
function scopesFor(key: string): SettingScope[] {
  const fullKey = `wat321.${key}`;
  const root = vscode.workspace.getConfiguration("wat321");
  const rootValues = root.inspect(key);
  const scopes: SettingScope[] = [
    { config: root, target: vscode.ConfigurationTarget.Global, label: "the user settings", held: rootValues?.globalValue },
  ];
  const folders = vscode.workspace.workspaceFolders ?? [];
  if (folders.length === 0 || applicationScopedSettingKeys().includes(fullKey)) return scopes;
  scopes.push({
    config: root,
    target: vscode.ConfigurationTarget.Workspace,
    label: "the workspace settings",
    held: rootValues?.workspaceValue,
  });
  if (!folderScopedSettingKeys().includes(fullKey)) return scopes;
  for (const folder of folders) {
    const config = vscode.workspace.getConfiguration("wat321", folder.uri);
    scopes.push({
      config,
      target: vscode.ConfigurationTarget.WorkspaceFolder,
      label: `the folder settings of "${folder.name}"`,
      held: config.inspect(key)?.workspaceFolderValue,
    });
  }
  return scopes;
}

/** Writes one key at every scope it can take, a clear only where a value
 * is held, and adds the label of each scope that refused, as a read-only
 * or broken settings file does, to `resisted`. Constraint: a read
 * returns the merged value, so a workspace override survives a reset of
 * the user value alone. */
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

/** Unticks the Reset checkbox: an explicit `false` at each scope that
 * holds a value, or at the user scope when none does. Constraint: the
 * Settings page can go on painting the box ticked until it is scrolled
 * away and back. The stored value is right, and nothing can repaint it. */
async function untickResetCheckbox(): Promise<void> {
  const scopes = scopesFor(SETTING.clearAllData);
  const held = scopes.filter((scope) => scope.held !== undefined);
  for (const { config, target } of held.length > 0 ? held : scopes.slice(0, 1)) {
    try {
      await config.update(SETTING.clearAllData, false, target);
    } catch {
      // the scope rejected the write
    }
  }
}

function removeQuietly(path: string): void {
  try {
    rmSync(path, { recursive: true, force: true });
  } catch {
    // best-effort
  }
}

async function resetWat321(onReset?: OnResetCallback): Promise<void> {
  // First, so a `true` left at any scope cannot stop the checkbox from
  // firing again.
  await untickResetCheckbox();

  const choice = await vscode.window.showWarningMessage(
    "This will reset all WAT321 settings to defaults and clear stored data. If any WAT321 tool appears unresponsive, this will reset every tool back to a known-good state. Continue?",
    CONFIRM_LABEL,
    "Cancel"
  );
  if (choice !== CONFIRM_LABEL) return;

  // Before the setting writes, so a workspace copy cannot shadow them.
  const resisted = new Set<string>(healStaleApplicationScopeKeys());

  try {
    await onReset?.();
  } catch {
    // a failing hook must not stop the reset
  }

  // Every key but the checkbox itself. Constraint: the bridge is
  // written off and not cleared, so it takes a fresh opt-in whatever
  // its default becomes.
  await Promise.all(
    Object.values(SETTING)
      .filter((key) => key !== SETTING.clearAllData)
      .map((key) =>
        updateAtEveryScope(key, key === SETTING.epicHandshakeEnabled ? false : undefined, resisted)
      )
  );

  // Only this window's state and the shared caches go. Constraint: the
  // scripts under `WAT321_ROOT` stay, because other windows' MCP
  // servers run from them.
  removeQuietly(clientStateDir());
  for (const name of [
    CLAUDE_USAGE_CACHE_FILENAME,
    CODEX_USAGE_CACHE_FILENAME,
    CODEX_MODEL_CATALOG_FILENAME,
    CODEX_UNLISTED_PINS_FILENAME,
  ]) {
    removeQuietly(join(WAT321_ROOT, name));
  }

  if (resisted.size === 0) {
    vscode.window.showInformationMessage("WAT321 settings cleared. All defaults restored.");
    return;
  }
  vscode.window.showWarningMessage(
    `WAT321 settings cleared, except where the change was refused: ${[...resisted].join(", ")}. The old values there still apply.`
  );
}

export function registerResetCommand(
  context: vscode.ExtensionContext,
  onReset?: OnResetCallback
): void {
  context.subscriptions.push(
    vscode.commands.registerCommand("wat321.clearAllSettings", () => resetWat321(onReset)),
    // Ticking the checkbox on the Settings page is the second trigger.
    vscode.workspace.onDidChangeConfiguration((event) => {
      if (!event.affectsConfiguration(`wat321.${SETTING.clearAllData}`)) return;
      const ticked = vscode.workspace
        .getConfiguration("wat321")
        .get<boolean>(SETTING.clearAllData, false);
      if (ticked) void resetWat321(onReset);
    })
  );
}
