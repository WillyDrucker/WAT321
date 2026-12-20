import * as vscode from "vscode";
import { makeBackItem, makeCancelItem, makePauseResumeItem } from "../../shared/ui/menuRows";
import { isPaused, refusedMidTurn } from "../bridgeWindowState";
import {
  listRecoverableSessions,
  recoverBridgeThread,
  type RecoverableSession,
} from "../codexThread/sessionRecovery";
import { loadBridgeThreadRecord } from "../codexThread/threadRecord";
import { EPIC_HANDSHAKE_MENU_TEXT, type Action, type DispatchAction } from "./menuActions";

/**
 * The session switcher, opened from the CODEX SESSION row. It lists
 * this workspace's earlier bridge sessions with the live one checked,
 * and picking another points the bridge record at it, so the next
 * prompt resumes that session.
 */
export async function showRecoverSessionPicker(
  workspacePath: string,
  inFlight: boolean,
  dispatch: DispatchAction
): Promise<void> {
  const sessions = listRecoverableSessions(workspacePath);
  if (sessions.length === 0) {
    void vscode.window.showInformationMessage(
      "Epic Handshake: no Codex sessions exist for this workspace yet. One is created on your next prompt to Codex."
    );
    return;
  }
  const current = loadBridgeThreadRecord(workspacePath);
  const paused = isPaused();

  type RecoverPick =
    | (vscode.QuickPickItem & {
        rowKind: "session";
        session: RecoverableSession;
      })
    | (vscode.QuickPickItem & { rowKind: "action"; action: Action });

  const sessionItems: RecoverPick[] = sessions.map((s) => {
    const isActive = s.threadId === current.threadId;
    const item: RecoverPick = {
      rowKind: "session",
      label: `${isActive ? "✔️ " : ""}S${s.sessionCounter}`,
      detail: `${s.displayName} - thread ${s.threadId.slice(0, 12)}...`,
      session: s,
    };
    if (s.createdAt) item.description = new Date(s.createdAt).toLocaleString();
    return item;
  });

  const items: RecoverPick[] = [
    // BACK returns to the Manage Codex sub-menu, this picker's parent.
    { ...makeBackItem(), action: "manage-sessions" as Action, rowKind: "action" as const },
    ...sessionItems,
    { ...makePauseResumeItem(paused, EPIC_HANDSHAKE_MENU_TEXT), rowKind: "action" as const },
    { ...makeCancelItem(EPIC_HANDSHAKE_MENU_TEXT), rowKind: "action" as const },
  ];

  const pick = await vscode.window.showQuickPick<RecoverPick>(items, {
    title: `Switch Codex session${paused ? " (paused)" : ""}`,
    placeHolder: "Pick a previous Codex session to reattach the bridge to",
  });
  if (!pick) return;

  if (pick.rowKind === "action") {
    await dispatch(pick.action, { ws: workspacePath, lateReplies: [], inFlight });
    return;
  }

  if (pick.session.threadId === current.threadId) {
    void vscode.window.showInformationMessage(
      `Epic Handshake: already attached to S${pick.session.sessionCounter}.`
    );
    return;
  }
  // The menu refuses this picker mid-turn, and a turn can start while
  // it is open.
  if (refusedMidTurn()) return;
  recoverBridgeThread(workspacePath, pick.session);
  void vscode.window.showInformationMessage(
    `Epic Handshake: reattached to S${pick.session.sessionCounter}. Next Claude to Codex prompt resumes this session.`
  );
}
