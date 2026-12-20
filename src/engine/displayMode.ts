import * as vscode from "vscode";
import type { ProviderKey } from "./contracts";
import { SETTING } from "./settingsKeys";

/**
 * The widget display mode, from `wat321.displayMode`. Auto is Compact
 * with two providers connected and Full otherwise. "Full + Compact"
 * splits: usage widgets stay Full while session tokens render Compact.
 */

export type DisplayMode = "full" | "compact" | "minimal";
type DisplayModeSetting = DisplayMode | "auto" | "full+compact";

function readDisplayModeSetting(): DisplayModeSetting {
  const config = vscode.workspace.getConfiguration("wat321");
  const mode = config.get<string>(SETTING.displayMode, "Auto").toLowerCase();
  if (mode === "full" || mode === "compact" || mode === "minimal") return mode;
  if (mode === "full + compact" || mode === "full+compact") return "full+compact";
  return "auto";
}

/** The connected providers. One whose CLI is not installed is activated
 * but not connected, and must not count here. */
const connectedProviders = new Set<ProviderKey>();

export function setProviderActive(key: ProviderKey, active: boolean): void {
  if (active) connectedProviders.add(key);
  else connectedProviders.delete(key);
}

export function isProviderActive(key: ProviderKey): boolean {
  return connectedProviders.has(key);
}

/** The mode the usage widgets render in. */
export function getDisplayMode(): DisplayMode {
  const setting = readDisplayModeSetting();
  if (setting === "full+compact") return "full";
  if (setting !== "auto") return setting;
  return connectedProviders.size >= 2 ? "compact" : "full";
}

/** The mode the session-token widgets render in, which differs from the
 * usage widgets only under "Full + Compact". */
export function getSessionTokenDisplayMode(): DisplayMode {
  return readDisplayModeSetting() === "full+compact" ? "compact" : getDisplayMode();
}
