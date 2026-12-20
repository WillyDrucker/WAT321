import * as vscode from "vscode";

/**
 * What WAT321 reads from its own manifest, the one VS Code loaded, so
 * neither a version literal nor a second copy of the settings schema
 * lives in source.
 */

/** Marketplace identity, `publisher.name` from package.json. */
const EXTENSION_ID = "WillyDrucker.wat321";

type ConfigurationSection = { properties?: Record<string, { scope?: unknown } | null> } | null;

/** The installed version. Protocol handshakes that name their client
 * send it. */
export function extensionVersion(): string {
  const raw: unknown = vscode.extensions.getExtension(EXTENSION_ID)?.packageJSON?.version;
  return typeof raw === "string" ? raw : "unknown";
}

/** The scopes whose settings a workspace folder's own settings hold. */
const FOLDER_SCOPES = new Set(["resource", "language-overridable", "machine-overridable"]);

/** The full key (`wat321.*`) of every setting the manifest declares
 * whose scope passes `wanted`. A setting naming none is `window`, as
 * VS Code reads it. */
function settingKeysWhere(wanted: (scope: string) => boolean): string[] {
  const declared: unknown =
    vscode.extensions.getExtension(EXTENSION_ID)?.packageJSON?.contributes?.configuration;
  const sections: ConfigurationSection[] = Array.isArray(declared)
    ? declared
    : [declared as ConfigurationSection];
  const keys: string[] = [];
  for (const section of sections) {
    for (const [key, definition] of Object.entries(section?.properties ?? {})) {
      const scope = typeof definition?.scope === "string" ? definition.scope : "window";
      if (wanted(scope)) keys.push(key);
    }
  }
  return keys;
}

/** Every setting VS Code keeps in the user settings only. */
export function applicationScopedSettingKeys(): string[] {
  return settingKeysWhere((scope) => scope === "application");
}

/** Every setting a workspace folder can set for itself. */
export function folderScopedSettingKeys(): string[] {
  return settingKeysWhere((scope) => FOLDER_SCOPES.has(scope));
}
