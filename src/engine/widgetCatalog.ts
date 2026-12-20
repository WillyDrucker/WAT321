import * as vscode from "vscode";
import { SETTING } from "./settingsKeys";

/**
 * Every WAT321 status-bar item: its id and its slot. VS Code stores a
 * user's right-click Hide against the id, so an id never changes, even
 * where the widget was renamed (`wat321.modelBridge` is OpenCode
 * Routes). The slot sets the order, slot 0 leftmost. Each widget
 * creates its own item from its entry.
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

/** The VS Code priority for a slot. VS Code reads it once, when the
 * item is created. */
export function getWidgetPriority(slot: number): number {
  const base = vscode.workspace
    .getConfiguration("wat321")
    .get<number>(SETTING.statusBarPriority, DEFAULT_BASE_PRIORITY);
  return base - slot;
}
