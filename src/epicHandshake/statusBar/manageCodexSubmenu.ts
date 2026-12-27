import * as vscode from "vscode";
import { makeBackItem, makeCancelItem, makePauseResumeItem } from "../../shared/ui/menuRows";
import { isBridgeBusy, isPaused } from "../bridgeWindowState";
import { codexSettingsRow } from "../codexSettings/codexSettingsLabels";
import { listRecoverableSessions } from "../codexThread/sessionRecovery";
import { loadBridgeThreadRecord } from "../codexThread/threadRecord";
import { findRepairableSessions } from "../repair/repairSessionsScan";
import { EPIC_HANDSHAKE_MENU_TEXT, makeInFlightLockedItem, type DispatchAction, type Item } from "./menuActions";

/**
 * The menu for the bridge's Codex session. What would change the session or its settings is locked while a
 * turn runs, since the turn goes on with what it started with. The rows stay, so the menu keeps its shape.
 */
export async function showManageCodexSubmenu(ws: string | null, dispatch: DispatchAction): Promise<void> {
  const paused = isPaused();
  // Asked anew, since a turn can have started while the main menu was open.
  const inFlight = isBridgeBusy(ws);
  const unlessBusy = (item: Item): Item => (inFlight ? makeInFlightLockedItem(item.label, item.description) : item);

  const record = ws !== null ? loadBridgeThreadRecord(ws) : null;
  const current = record !== null && record.threadId !== null ? `S${record.sessionCounter}` : null;
  const ofCurrent = current === null ? "" : ` (${current})`;
  const all = ws !== null ? listRecoverableSessions(ws) : [];
  // Sessions on a model that Codex doesn't list any more.
  const repairable = findRepairableSessions(ws, all);

  const items: Item[] = [
    makeBackItem(),
    unlessBusy({ ...codexSettingsRow(), iconPath: new vscode.ThemeIcon("symbol-method"), action: "codex-settings" }),
    unlessBusy({
      label: `CODEX SESSION: ${current === null ? "Created on next prompt to Codex" : `Epic Handshake Claude-to-Codex ${current}`}`,
      iconPath: new vscode.ThemeIcon("history"),
      action: "recover",
    }),
    unlessBusy({
      label: `COMPACT CODEX SESSION${ofCurrent}`,
      description: "Free up context.",
      detail: current === null ? undefined : "Codex replaces the session's history with its own summary.",
      iconPath: new vscode.ThemeIcon("fold"),
      action: "compact",
    }),
    unlessBusy({
      label: "RESET CODEX SESSION",
      description: "Fresh session on next prompt.",
      detail: "Keeps the old session visible in Codex's own history.",
      iconPath: new vscode.ThemeIcon("refresh"),
      action: "reset",
    }),
    unlessBusy({
      label: `DELETE CODEX SESSION${ofCurrent}`,
      description: "Remove the active session.",
      detail:
        current === null
          ? undefined
          : "Deletes the currently active \"Epic Handshake\" session. Fresh session on next prompt.",
      iconPath: new vscode.ThemeIcon("trash"),
      action: "delete",
    }),
    unlessBusy({
      label: `DELETE ALL CODEX SESSIONS (${all.length})`,
      description: all.length === 0 ? "Nothing to clear right now." : "Removes every bridge session for this workspace.",
      detail: all.length === 0 ? undefined : "Fresh session on next prompt.",
      iconPath: new vscode.ThemeIcon("trash"),
      action: "delete-all",
    }),
  ];
  if (repairable.length > 0) {
    items.push(
      unlessBusy({
        label: `REPAIR SESSIONS (${repairable.length})`,
        description: "Repair stale sessions.",
        detail: "Attempts repairs if \"Epic Handshake\" session is experiencing a problem.",
        iconPath: new vscode.ThemeIcon("tools"),
        action: "repair-sessions",
      })
    );
  }
  items.push(makePauseResumeItem(paused, EPIC_HANDSHAKE_MENU_TEXT), makeCancelItem(EPIC_HANDSHAKE_MENU_TEXT));

  const pick = await vscode.window.showQuickPick(items, {
    title: `Manage Codex${paused ? " (paused)" : ""}`,
    placeHolder: "Choose an action",
  });
  if (pick) await dispatch(pick.action, { ws, lateReplies: [], inFlight });
}
