import * as vscode from "vscode";
import { openWorkspacePath } from "../../engine/openWorkspace";
import { refusedMidTurn } from "../bridgeWindowState";
import { listRecoverableSessions } from "../codexThread/sessionRecovery";
import { bridgeThreadDisplayName, bridgeThreadNamePattern } from "../codexThread/threadNaming";
import { loadBridgeThreadRecordIfExists } from "../codexThread/threadRecord";
import type { EpicHandshakeLogger } from "../epicHandshakeLogger";
import { explainNoSessions } from "./deleteCommandDiagnostic";
import { clearBridgeThreadRecord, deleteRolloutFiles, removeIndexEntries } from "./deleteCommandSteps";

/**
 * Deletes the bridge's Codex sessions of this project, one or all, with their files and their names in
 * Codex's list. Those are Codex's own files, so it asks first. The answer is for what it named: when a turn
 * began or the sessions changed while it asked, nothing is deleted.
 */

const FILE_IN_USE =
  "Another program may have the file open. The WAT321: Epic Handshake output has the reason.";

function inform(message: string): void {
  void vscode.window.showInformationMessage(`Epic Handshake: ${message}`);
}

function warn(message: string): void {
  void vscode.window.showWarningMessage(`Epic Handshake: ${message}`);
}

function nextSession(counter: number | null): string {
  return `Next Claude to Codex prompt spawns ${counter !== null ? `S${counter}` : "a fresh session"}.`;
}

export async function deleteCurrentCodexSession(logger: EpicHandshakeLogger): Promise<void> {
  const workspacePath = openWorkspacePath();
  if (workspacePath === null) return warn("no workspace folder open.");
  const record = loadBridgeThreadRecordIfExists(workspacePath);
  if (record === null) return inform("no Codex session exists for this workspace.");
  if (record.threadId === null) return inform("no active Codex session to delete (counter is already reset).");

  const answer = await vscode.window.showWarningMessage(
    `Delete Codex session "${bridgeThreadDisplayName(workspacePath, record.sessionCounter)}"? Removes the rollout file and strips the entry from Codex's session index. The next Claude-to-Codex prompt spawns a fresh session at the lowest free S<n>.`,
    "Delete",
    "Cancel"
  );
  if (answer !== "Delete" || refusedMidTurn()) return;
  const current = loadBridgeThreadRecordIfExists(workspacePath);
  if (current?.threadId !== record.threadId) {
    return inform("the active Codex session changed while the confirmation was open, so nothing was deleted.");
  }

  const session = `S${record.sessionCounter}`;
  const ids = new Set([record.threadId]);
  const { removed, kept } = deleteRolloutFiles(ids, logger);
  if (kept.size > 0) return warn(`${session} was not deleted, because its session file could not be removed. ${FILE_IN_USE}`);
  const entries = removeIndexEntries(ids, null, logger);
  const next = clearBridgeThreadRecord(current, logger);
  logger.info(`codex session ${session} deleted: ${removed} files, ${entries} names. Next: S${next ?? "?"}`);
  inform(`${session} deleted. ${nextSession(next)}`);
}

export async function deleteAllCodexSessions(logger: EpicHandshakeLogger): Promise<void> {
  const workspacePath = openWorkspacePath();
  if (workspacePath === null) return warn("no workspace folder open.");
  const sessions = listRecoverableSessions(workspacePath);
  if (sessions.length === 0) return sayNoneFound(workspacePath, logger);

  const answer = await vscode.window.showWarningMessage(
    `Delete ALL ${sessions.length} Codex bridge session${sessions.length === 1 ? "" : "s"} for this workspace? Sessions: ${sessions.map((s) => s.displayName).join(", ")}.`,
    "Delete All",
    "Cancel"
  );
  if (answer !== "Delete All" || refusedMidTurn()) return;
  const ids = new Set(sessions.map((s) => s.threadId));
  const now = listRecoverableSessions(workspacePath);
  if (now.length !== ids.size || now.some((s) => !ids.has(s.threadId))) {
    return inform("this workspace's Codex sessions changed while the confirmation was open, so nothing was deleted. Run Delete All again.");
  }

  const { removed, kept } = deleteRolloutFiles(ids, logger);
  const deleted = new Set([...ids].filter((id) => !kept.has(id)));
  const entries = removeIndexEntries(deleted, bridgeThreadNamePattern(workspacePath), logger);
  const record = loadBridgeThreadRecordIfExists(workspacePath);
  const isRecordKept = record === null || (record.threadId !== null && kept.has(record.threadId));
  const next = isRecordKept ? null : clearBridgeThreadRecord(record, logger);
  logger.info(`${deleted.size} of ${sessions.length} codex sessions deleted: ${removed} files, ${entries} names`);
  if (kept.size > 0) {
    return warn(`deleted ${deleted.size} of ${sessions.length} Codex sessions. The rest could not be removed and are still listed. ${FILE_IN_USE}`);
  }
  inform(`deleted ${sessions.length} Codex session${sessions.length === 1 ? "" : "s"}. ${nextSession(next)}`);
}

async function sayNoneFound(workspacePath: string, logger: EpicHandshakeLogger): Promise<void> {
  const why = explainNoSessions(workspacePath);
  if (why === null) return inform("no Codex bridge sessions found for this workspace.");
  logger.info(`no sessions of ${workspacePath}:\n${why.lines.map((line) => `  ${line}`).join("\n")}`);
  const pick = await vscode.window.showInformationMessage(`Epic Handshake: ${why.summary}`, "View details");
  if (pick === "View details") logger.show();
}
