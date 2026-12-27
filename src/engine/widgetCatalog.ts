import * as vscode from "vscode";
import { SETTING } from "./settingsKeys";

/**
 * The items on the status bar with their id and their place, from the left. VS Code remembers a hidden item
 * by its id, so no id ever changes, not even where the name did: `modelBridge` is OpenCode Routes.
 */
export const WIDGET = {
  claudeUsage5H: { id: "wat321.session", slot: 0 },
  claudeUsageStatus: { id: "wat321.claudeUsageStatus", slot: 1 },
  claudeUsageWeekly: { id: "wat321.weekly", slot: 2 },
  codexUsage5H: { id: "wat321.codexSession", slot: 3 },
  codexUsageStatus: { id: "wat321.codexUsageStatus", slot: 4 },
  codexUsageWeekly: { id: "wat321.codexWeekly", slot: 5 },
  claudeSessionTokens: { id: "wat321.sessionTokens", slot: 6 },
  epicHandshake: { id: "wat321.epicHandshake", slot: 7 },
  codexSessionTokens: { id: "wat321.codexSessionTokens", slot: 8 },
  openCodeRoutes: { id: "wat321.modelBridge", slot: 9 },
} as const;

const DEFAULT_BASE_PRIORITY = 1001;

/** VS Code asks for it once, when the item is made. */
export function getWidgetPriority(slot: number): number {
  const base = vscode.workspace
    .getConfiguration("wat321")
    .get<number>(SETTING.statusBarPriority, DEFAULT_BASE_PRIORITY);
  return base - slot;
}
