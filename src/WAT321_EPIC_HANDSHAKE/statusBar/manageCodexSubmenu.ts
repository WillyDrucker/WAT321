import * as vscode from "vscode";
import { makeBackItem, makeCancelItem, makePauseResumeItem } from "../../shared/ui/menuRows";
import { isBridgeBusy, isPaused } from "../bridgeWindowState";
import {
  codexDefaultsHeadline,
  codexDefaultsSubline,
} from "../codexSettings/codexDefaultsPicker";
import { listRecoverableSessions } from "../codexThread/sessionRecovery";
import { loadBridgeThreadRecord } from "../codexThread/threadRecord";
import { findRepairableSessions } from "../repair/repairSessionsScan";
import {
  EPIC_HANDSHAKE_MENU_TEXT,
  makeInFlightLockedItem,
  type DispatchAction,
  type Item,
} from "./menuActions";

/**
 * The Manage Codex sub-menu: Codex defaults, the session switcher,
 * compact, reset, delete, delete all, and repair. Every row that would
 * change the session or its settings is locked while a turn runs, since
 * the running turn is bound to the session as it was dispatched.
 */
export async function showManageCodexSubmenu(
  ws: string | null,
  dispatch: DispatchAction
): Promise<void> {
  const paused = isPaused();
  // Read on open, so a turn that started since the parent menu was
  // drawn still locks these rows.
  const inFlight = isBridgeBusy(ws);
  const recoverable = ws !== null ? listRecoverableSessions(ws) : [];

  const headline = codexDefaultsHeadline();
  const subline = codexDefaultsSubline();
  const codexDefaultsItem: Item = inFlight
    ? makeInFlightLockedItem(headline, subline)
    : {
        label: headline,
        description: subline,
        iconPath: new vscode.ThemeIcon("symbol-method"),
        action: "codex-defaults",
      };

  // The session row names the live session, or says one is created on
  // the next prompt, and opens the switcher.
  const currentRecord = ws !== null ? loadBridgeThreadRecord(ws) : null;
  const currentCounter =
    currentRecord !== null && currentRecord.threadId !== null
      ? currentRecord.sessionCounter
      : null;
  const currentSessionLabel =
    currentCounter !== null
      ? `Epic Handshake Claude-to-Codex S${currentCounter}`
      : "Created on next prompt to Codex";
  const currentItemLabel = `CODEX SESSION: ${currentSessionLabel}`;
  const currentItem: Item = inFlight
    ? makeInFlightLockedItem(currentItemLabel)
    : {
        label: currentItemLabel,
        iconPath: new vscode.ThemeIcon("history"),
        action: "recover",
      };

  // A turn and a compaction cannot share the thread: Codex refuses a
  // prompt sent while a compaction runs.
  const compactItemLabel =
    currentCounter !== null
      ? `COMPACT CODEX SESSION (S${currentCounter})`
      : "COMPACT CODEX SESSION";
  const compactItem: Item = inFlight
    ? makeInFlightLockedItem(compactItemLabel, "Free up context.")
    : {
        label: compactItemLabel,
        description: "Free up context.",
        detail:
          currentCounter !== null
            ? "Codex replaces the session's history with its own summary."
            : undefined,
        iconPath: new vscode.ThemeIcon("fold"),
        action: "compact",
      };

  const resetItem: Item = inFlight
    ? makeInFlightLockedItem("RESET CODEX SESSION", "Fresh session on next prompt.")
    : {
        label: "RESET CODEX SESSION",
        description: "Fresh session on next prompt.",
        detail: "Keeps the old session visible in Codex's own history.",
        iconPath: new vscode.ThemeIcon("refresh"),
        action: "reset",
      };

  // Shown even with no live session, so the menu keeps its shape. The
  // command answers with a toast when there is nothing to delete.
  const deleteItemLabel =
    currentCounter !== null
      ? `DELETE CODEX SESSION (S${currentCounter})`
      : "DELETE CODEX SESSION";
  const deleteItem: Item = inFlight
    ? makeInFlightLockedItem(deleteItemLabel, "Remove the active session.")
    : {
        label: deleteItemLabel,
        description: "Remove the active session.",
        detail:
          currentCounter !== null
            ? "Deletes the currently active \"Epic Handshake\" session. Fresh session on next prompt."
            : undefined,
        iconPath: new vscode.ThemeIcon("trash"),
        action: "delete",
      };

  const deleteAllItemLabel = `DELETE ALL CODEX SESSIONS (${recoverable.length})`;
  const deleteAllDescription =
    recoverable.length === 0
      ? "Nothing to clear right now."
      : "Removes every bridge session for this workspace.";
  const deleteAllItem: Item = inFlight
    ? makeInFlightLockedItem(deleteAllItemLabel, deleteAllDescription)
    : {
        label: deleteAllItemLabel,
        description: deleteAllDescription,
        detail:
          recoverable.length === 0 ? undefined : "Fresh session on next prompt.",
        iconPath: new vscode.ThemeIcon("trash"),
        action: "delete-all",
      };

  // Shown only when a session stores a model the running Codex no
  // longer lists.
  const repairable = findRepairableSessions(ws, recoverable);
  const repairItem: Item | null =
    repairable.length > 0
      ? inFlight
        ? makeInFlightLockedItem(
            `REPAIR SESSIONS (${repairable.length})`,
            "Repair stale sessions."
          )
        : {
            label: `REPAIR SESSIONS (${repairable.length})`,
            description: "Repair stale sessions.",
            detail:
              "Attempts repairs if \"Epic Handshake\" session is experiencing a problem.",
            iconPath: new vscode.ThemeIcon("tools"),
            action: "repair-sessions",
          }
      : null;

  const items: Item[] = [
    makeBackItem(),
    codexDefaultsItem,
    currentItem,
    compactItem,
    resetItem,
    deleteItem,
    deleteAllItem,
    ...(repairItem ? [repairItem] : []),
    makePauseResumeItem(paused, EPIC_HANDSHAKE_MENU_TEXT),
    makeCancelItem(EPIC_HANDSHAKE_MENU_TEXT),
  ];

  const pick = await vscode.window.showQuickPick(items, {
    title: `Manage Codex${paused ? " (paused)" : ""}`,
    placeHolder: "Choose an action",
  });
  if (!pick) return;

  await dispatch(pick.action, { ws, lateReplies: [], inFlight });
}
