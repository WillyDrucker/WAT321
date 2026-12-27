import * as vscode from "vscode";
import type { ProviderKey } from "./contracts";
import { SETTING } from "./settingsKeys";

/**
 * How much the items show, from `wat321.displayMode`. Auto is compact with two providers and full with one.
 * "Full + Compact" shows usage in full and sessions compact.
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

/** Those whose CLI is on this machine. A provider can be turned on without one, and then has no items to make
 * room for. */
const connectedProviders = new Set<ProviderKey>();

export function setProviderActive(key: ProviderKey, active: boolean): void {
  if (active) connectedProviders.add(key);
  else connectedProviders.delete(key);
}

export function isProviderActive(key: ProviderKey): boolean {
  return connectedProviders.has(key);
}

/** For the usage items. */
export function getDisplayMode(): DisplayMode {
  const setting = readDisplayModeSetting();
  if (setting === "full+compact") return "full";
  if (setting !== "auto") return setting;
  return connectedProviders.size >= 2 ? "compact" : "full";
}

/** For the session items. */
export function getSessionTokenDisplayMode(): DisplayMode {
  return readDisplayModeSetting() === "full+compact" ? "compact" : getDisplayMode();
}

/** With it off, nothing takes a color for how full it is. */
export function isHeatmapEnabled(): boolean {
  return vscode.workspace.getConfiguration("wat321").get<boolean>(SETTING.enableHeatmap, true);
}
