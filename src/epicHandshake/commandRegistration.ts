import * as vscode from "vscode";
import { openWorkspacePath } from "../engine/openWorkspace";
import { isBridgeBusy, refusedMidTurn } from "./bridgeWindowState";
import { stageClipboardImageCommand } from "./clipboard/stageClipboardCommand";
import { type CompactOutcome, describeCompactOutcome } from "./codexThread/threadCompaction";
import { nextCollisionFreeCounter } from "./codexThread/threadNaming";
import { loadBridgeThreadRecord, resetBridgeThread } from "./codexThread/threadRecord";
import type { EpicHandshakeLogger } from "./epicHandshakeLogger";
import { setEpicHandshakeEnabled } from "./epicHandshakeSetting";
import { deleteAllCodexSessions, deleteCurrentCodexSession } from "./repair/deleteCommand";

/**
 * The bridge's commands, for the palette and for its own menu. Each one that changes the session looks for
 * itself whether a turn runs, and once more after it asked.
 */

interface CommandDeps {
  logger: EpicHandshakeLogger;
  refreshStatusBar: () => void;
  restartCodexBridge: () => Promise<void>;
  compactCodexSession: () => Promise<CompactOutcome>;
}

export function registerEpicHandshakeCommands(deps: CommandDeps): vscode.Disposable[] {
  const { logger, refreshStatusBar } = deps;
  const commands: Record<string, () => Promise<void>> = {
    "wat321.epicHandshake.enable": () => setEpicHandshakeEnabled(true),
    "wat321.epicHandshake.disable": () => setEpicHandshakeEnabled(false),
    "wat321.epicHandshake.resetCodexSession": () => resetCodexSession(deps),
    "wat321.epicHandshake.compactCodexSession": () => compactCodexSession(deps),
    "wat321.epicHandshake.deleteCodexSession": async () => {
      if (refusedMidTurn()) return;
      await deleteCurrentCodexSession(logger);
      refreshStatusBar();
    },
    "wat321.epicHandshake.deleteAllCodexSessions": async () => {
      if (refusedMidTurn()) return;
      await deleteAllCodexSessions(logger);
      refreshStatusBar();
    },
    "wat321.epicHandshake.stageClipboardImage": () => stageClipboardImageCommand(logger),
    "wat321.epicHandshake.restartCodexBridge": deps.restartCodexBridge,
  };
  return Object.entries(commands).map(([id, run]) => vscode.commands.registerCommand(id, run));
}

function warnNoFolder(): void {
  void vscode.window.showWarningMessage("Epic Handshake: no workspace folder open.");
}

async function resetCodexSession({ logger, refreshStatusBar }: CommandDeps): Promise<void> {
  const workspacePath = openWorkspacePath();
  if (workspacePath === null) return warnNoFolder();
  if (refusedMidTurn()) return;
  const answer = await vscode.window.showInformationMessage(
    `Roll Codex to the next session? The current session stays visible in Codex's history. Next Claude to Codex prompt spawns a fresh S${nextCollisionFreeCounter(workspacePath)}.`,
    "Reset",
    "Cancel"
  );
  if (answer !== "Reset" || refusedMidTurn()) return;
  const { sessionCounter } = resetBridgeThread(workspacePath);
  refreshStatusBar();
  void vscode.window.showInformationMessage(
    `Epic Handshake: Codex session reset. Next Claude to Codex prompt spawns S${sessionCounter}.`
  );
  logger.info(`codex session reset -> S${sessionCounter}`);
}

async function compactCodexSession(deps: CommandDeps): Promise<void> {
  const workspacePath = openWorkspacePath();
  if (workspacePath === null) return warnNoFolder();
  const { threadId, sessionCounter } = loadBridgeThreadRecord(workspacePath);
  // Nothing to ask about without a session, or while a turn runs on it.
  if (threadId === null) return sayCompactOutcome({ kind: "no-session" });
  if (isBridgeBusy(workspacePath)) return sayCompactOutcome({ kind: "busy" });
  const answer = await vscode.window.showInformationMessage(
    `Compact Codex session S${sessionCounter}? Codex replaces its history with a summary to free up context.`,
    "Compact Codex",
    "Cancel"
  );
  if (answer !== "Compact Codex") return;
  const outcome = await vscode.window.withProgress(
    { location: vscode.ProgressLocation.Window, title: `WAT321: compacting Codex session S${sessionCounter}` },
    deps.compactCodexSession
  );
  deps.refreshStatusBar();
  sayCompactOutcome(outcome);
}

function sayCompactOutcome(outcome: CompactOutcome): void {
  const line = `Epic Handshake: ${describeCompactOutcome(outcome)}`;
  if (outcome.kind === "failed") void vscode.window.showWarningMessage(line);
  else void vscode.window.showInformationMessage(line);
}
