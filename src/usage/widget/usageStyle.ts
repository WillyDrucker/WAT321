import * as vscode from "vscode";
import type { ProviderKey } from "../../engine/contracts";
import { SETTING } from "../../engine/settingsKeys";

/** Whether a bar fills with what's used, or drains with what's left. */
export type UsageStyle = "used" | "remaining";

/** The user's pick, or the one the provider's own page has. */
export function usageStyle(provider: ProviderKey): UsageStyle {
  const setting = vscode.workspace.getConfiguration("wat321").get<string>(SETTING.usageDisplay, "Auto");
  if (setting === "Show Used") return "used";
  if (setting === "Show Remaining") return "remaining";
  return provider === "claude" ? "used" : "remaining";
}

/** The percent a bar and a tooltip name. */
export function shownPct(usedPct: number, style: UsageStyle): number {
  return style === "used" ? usedPct : Math.max(0, 100 - usedPct);
}
