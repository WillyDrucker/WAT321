import * as vscode from "vscode";
import { refusedMidTurn } from "../bridgeWindowState";
import { listRecoverableSessions } from "../codexThread/sessionRecovery";
import {
  bridgeThreadDisplayName,
  bridgeThreadNamePattern,
} from "../codexThread/threadNaming";
import { loadBridgeThreadRecordIfExists } from "../codexThread/threadRecord";
import type { EpicHandshakeLogger } from "../epicHandshakeLogger";
import { buildDeleteAllDiagnostic } from "./deleteCommandDiagnostic";
import {
  clearBridgeThreadRecord,
  deleteRolloutFilesByThreadId,
  stripSessionIndexEntries,
} from "./deleteCommandSteps";

/**
 * Deletes this workspace's Codex bridge sessions, one or all. A delete
 * removes the rollout file, strips the session's entry from Codex's
 * index, and clears the bridge record, so the next prompt starts a
 * fresh session. These are Codex's own files, which is why every delete
 * asks first, then checks that no turn started and the sessions are
 * still the ones it named. Reset is the choice that leaves them alone.
 */

/** Said when a rollout would not unlink. The log line names the file. */
const UNLINK_REFUSED_HINT =
  "Another program may have the file open. The WAT321: Epic Handshake output has the reason.";

export async function deleteCurrentCodexSession(
  logger: EpicHandshakeLogger
): Promise<void> {
  const workspacePath = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
  if (workspacePath === undefined) {
    void vscode.window.showWarningMessage(
      "Epic Handshake: no workspace folder open."
    );
    return;
  }

  const record = loadBridgeThreadRecordIfExists(workspacePath);
  if (record === null) {
    void vscode.window.showInformationMessage(
      "Epic Handshake: no Codex session exists for this workspace."
    );
    return;
  }

  if (record.threadId === null) {
    void vscode.window.showInformationMessage(
      "Epic Handshake: no active Codex session to delete (counter is already reset)."
    );
    return;
  }

  const sessionName = bridgeThreadDisplayName(workspacePath, record.sessionCounter);
  const confirmation = await vscode.window.showWarningMessage(
    `Delete Codex session "${sessionName}"? Removes the rollout file and strips the entry from Codex's session index. The next Claude-to-Codex prompt spawns a fresh session at the lowest free S<n>.`,
    "Delete",
    "Cancel"
  );
  if (confirmation !== "Delete") return;

  // A turn can start, and the session can change, while the dialog is
  // open.
  if (refusedMidTurn()) return;
  const current = loadBridgeThreadRecordIfExists(workspacePath);
  if (current === null || current.threadId !== record.threadId) {
    void vscode.window.showInformationMessage(
      "Epic Handshake: the active Codex session changed while the confirmation was open, so nothing was deleted."
    );
    return;
  }

  const threadIds = new Set([record.threadId]);
  const rollouts = deleteRolloutFilesByThreadId(
    threadIds,
    logger,
    "rollout delete partial"
  );
  if (rollouts.kept.size > 0) {
    void vscode.window.showWarningMessage(
      `Epic Handshake: S${record.sessionCounter} was not deleted, because its session file could not be removed. ${UNLINK_REFUSED_HINT}`
    );
    return;
  }
  const strippedIndexLines = stripSessionIndexEntries(
    threadIds,
    null,
    logger,
    "session_index strip failed"
  );
  const projectedNext = clearBridgeThreadRecord(
    workspacePath,
    current,
    logger,
    "bridge-thread record null failed"
  );

  logger.info(
    `codex session S${record.sessionCounter} deleted: ${rollouts.removed} rollouts, ${strippedIndexLines} index entries. Next: S${projectedNext ?? "?"}`
  );
  void vscode.window.showInformationMessage(
    `Epic Handshake: S${record.sessionCounter} deleted. Next Claude to Codex prompt spawns ${projectedNext !== null ? `S${projectedNext}` : "a fresh session"}.`
  );
}

/** Delete every bridge session of this workspace. The lister matches on
 * the rollout's own working directory, which is what keeps a sibling
 * workspace with the same folder name out of the sweep. The index strip
 * also drops entries whose rollout is already gone, so session
 * numbering can start over at S1. */
export async function deleteAllCodexSessions(
  logger: EpicHandshakeLogger
): Promise<void> {
  const workspacePath = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
  if (workspacePath === undefined) {
    void vscode.window.showWarningMessage(
      "Epic Handshake: no workspace folder open."
    );
    return;
  }

  const sessions = listRecoverableSessions(workspacePath);
  if (sessions.length === 0) {
    const diag = buildDeleteAllDiagnostic(workspacePath);
    if (diag === null) {
      void vscode.window.showInformationMessage(
        "Epic Handshake: no Codex bridge sessions found for this workspace."
      );
      return;
    }
    // The per-entry breakdown goes to the output channel, and the toast
    // points there.
    logger.info("[delete-all] (0) diagnostic:");
    for (const row of diag.rows) logger.info(`  ${row}`);
    logger.info(`[delete-all] workspace=${workspacePath} basename=${diag.basename}`);
    const pick = await vscode.window.showInformationMessage(
      `Epic Handshake: ${diag.summary}`,
      "View details"
    );
    if (pick === "View details") logger.show();
    return;
  }

  const confirmation = await vscode.window.showWarningMessage(
    `Delete ALL ${sessions.length} Codex bridge session${sessions.length === 1 ? "" : "s"} for this workspace? Sessions: ${sessions.map((s) => s.displayName).join(", ")}.`,
    "Delete All",
    "Cancel"
  );
  if (confirmation !== "Delete All") return;

  // The answer covers the sessions the dialog named. A turn that
  // started, or a session that came or went, while it was open means
  // it no longer covers what is on disk.
  if (refusedMidTurn()) return;
  const threadIds = new Set(sessions.map((s) => s.threadId));
  const sessionsNow = listRecoverableSessions(workspacePath);
  if (
    sessionsNow.length !== threadIds.size ||
    sessionsNow.some((s) => !threadIds.has(s.threadId))
  ) {
    void vscode.window.showInformationMessage(
      "Epic Handshake: this workspace's Codex sessions changed while the confirmation was open, so nothing was deleted. Run Delete All again."
    );
    return;
  }

  const rollouts = deleteRolloutFilesByThreadId(
    threadIds,
    logger,
    "bulk rollout delete partial"
  );
  const deleted = new Set([...threadIds].filter((id) => !rollouts.kept.has(id)));
  const strippedIndexLines = stripSessionIndexEntries(
    deleted,
    bridgeThreadNamePattern(workspacePath),
    logger,
    "bulk session_index strip failed"
  );
  // The record is kept only when it points at a session still on disk.
  const active = loadBridgeThreadRecordIfExists(workspacePath);
  const activeKept =
    typeof active?.threadId === "string" && rollouts.kept.has(active.threadId);
  const projectedNext = activeKept
    ? null
    : clearBridgeThreadRecord(workspacePath, active, logger, "bridge-thread record null failed");

  logger.info(
    `bulk codex session delete: ${sessions.length} threads targeted, ${rollouts.removed} rollouts removed, ${rollouts.kept.size} kept, ${strippedIndexLines} index entries stripped${projectedNext !== null ? `, next=S${projectedNext}` : ""}`
  );
  if (rollouts.kept.size > 0) {
    void vscode.window.showWarningMessage(
      `Epic Handshake: deleted ${deleted.size} of ${sessions.length} Codex sessions. The rest could not be removed and are still listed. ${UNLINK_REFUSED_HINT}`
    );
    return;
  }
  void vscode.window.showInformationMessage(
    `Epic Handshake: deleted ${sessions.length} Codex session${sessions.length === 1 ? "" : "s"}. Next Claude to Codex prompt spawns ${projectedNext !== null ? `S${projectedNext}` : "a fresh session"}.`
  );
}
