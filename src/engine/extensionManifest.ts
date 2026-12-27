import * as vscode from "vscode";
import { isJsonObject, type JsonObject, objectIn, objectsIn, textIn } from "./json";

/** What the package says about itself, as VS Code read it: its version and the scope of each setting. */

const EXTENSION_ID = "WillyDrucker.wat321";

function manifest(): JsonObject | null {
  const packageJson: unknown = vscode.extensions.getExtension(EXTENSION_ID)?.packageJSON;
  return isJsonObject(packageJson) ? packageJson : null;
}

/** Codex asks each client for one. */
export function extensionVersion(): string {
  return textIn(manifest(), "version") ?? "unknown";
}

/** The scopes a folder can have its own value for. */
const FOLDER_SCOPES = new Set(["resource", "language-overridable", "machine-overridable"]);

/** The settings, by their full key, whose scope is `wanted`. One that names none is `window`. */
function settingKeysWhere(wanted: (scope: string) => boolean): string[] {
  return objectsIn(objectIn(manifest(), "contributes"), "configuration")
    .map((section) => objectIn(section, "properties") ?? {})
    .flatMap((properties) => Object.keys(properties).filter((key) => wanted(textIn(objectIn(properties, key), "scope") ?? "window")));
}

/** Those VS Code only takes from the user's own settings. */
export function applicationScopedSettingKeys(): string[] {
  return settingKeysWhere((scope) => scope === "application");
}

export function folderScopedSettingKeys(): string[] {
  return settingKeysWhere((scope) => FOLDER_SCOPES.has(scope));
}
