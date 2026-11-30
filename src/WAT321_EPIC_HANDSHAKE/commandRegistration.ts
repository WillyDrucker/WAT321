import * as vscode from "vscode";
import { SETTING } from "../engine/settingsKeys";
import {
  deleteAllCodexSessions,
  deleteCurrentCodexSession,
} from "./repair/deleteCommand";
import { stageClipboardImageCommand } from "./stageClipboardImage";
import {
  describeCompactOutcome,
  type CompactOutcome,
} from "./codexThread/threadCompaction";
import { loadBridgeThreadRecord, resetBridgeThread } from "./codexThread/threadRecord";
import type { EpicHandshakeLogger } from "./epicHandshakeLogger";
import { isBridgeBusy } from "./statusBar/statusBarState";

/**
 * Command palette registration. Each command is a thin shim over a
 * tier-level operation, so the lifecycle shell holds only the
 * activate/deactivate plumbing.
 *
 * `refreshStatusBar` threads state from the tier through here - we do
 * not import the tier class itself to keep the dependency one-
 * directional.
 */

interface CommandRegistrationDeps {
  logger: EpicHandshakeLogger;
  refreshStatusBar: () => void;
  /** Cancel any in-flight bridge turn, force-kill the dispatcher's
   * Codex app-server child process, and wipe per-workspace runtime
   * flags. Bridge thread record (S<n>), mode flags, and late replies
   * are preserved - only stuck runtime state is cleared. Backs the
   * "Restart Codex Bridge" main-menu action. Zero Claude impact. */
  restartCodexBridge: () => Promise<void>;
  /** Compact the active Codex session in place and report how it went.
   * Resolves `busy` rather than queueing when a turn holds the thread. */
  compactCodexSession: () => Promise<CompactOutcome>;
}

export function registerEpicHandshakeCommands(
  deps: CommandRegistrationDeps
): vscode.Disposable[] {
  const { logger, refreshStatusBar, restartCodexBridge, compactCodexSession } = deps;
  return [
    vscode.commands.registerCommand("wat321.epicHandshake.enable", async () => {
      await vscode.workspace
        .getConfiguration("wat321")
        .update(
          SETTING.epicHandshakeEnabled,
          true,
          vscode.ConfigurationTarget.Global
        );
    }),
    vscode.commands.registerCommand(
      "wat321.epicHandshake.disable",
      async () => {
        await vscode.workspace
          .getConfiguration("wat321")
          .update(
            SETTING.epicHandshakeEnabled,
            false,
            vscode.ConfigurationTarget.Global
          );
      }
    ),
    vscode.commands.registerCommand(
      "wat321.epicHandshake.resetCodexSession",
      async () => {
        const ws = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
        if (ws === undefined) {
          void vscode.window.showWarningMessage(
            "Epic Handshake: no workspace folder open."
          );
          return;
        }
        const current = loadBridgeThreadRecord(ws);
        const nextCounter = current.sessionCounter + 1;
        const confirm = await vscode.window.showInformationMessage(
          `Roll Codex to the next session? The current session stays visible in Codex's history. Next Claude to Codex prompt spawns a fresh S${nextCounter}.`,
          "Reset",
          "Cancel"
        );
        if (confirm !== "Reset") return;
        const next = resetBridgeThread(ws);
        refreshStatusBar();
        void vscode.window.showInformationMessage(
          `Epic Handshake: Codex session reset. Next Claude to Codex prompt spawns S${next.sessionCounter}.`
        );
        logger.info(`codex session reset -> S${next.sessionCounter}`);
      }
    ),
    vscode.commands.registerCommand(
      "wat321.epicHandshake.compactCodexSession",
      async () => {
        const ws = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
        if (ws === undefined) {
          void vscode.window.showWarningMessage(
            "Epic Handshake: no workspace folder open."
          );
          return;
        }
        const current = loadBridgeThreadRecord(ws);
        // With no session, or a turn on the thread, there is nothing to
        // confirm, so those answer at once instead of offering a choice.
        const blocked: CompactOutcome | null =
          current.threadId === null
            ? { kind: "no-session" }
            : isBridgeBusy(ws)
              ? { kind: "busy" }
              : null;
        if (blocked !== null) {
          void vscode.window.showInformationMessage(
            `Epic Handshake: ${describeCompactOutcome(blocked)}`
          );
          return;
        }
        const session = `S${current.sessionCounter}`;
        const confirm = await vscode.window.showInformationMessage(
          `Compact Codex session ${session}? Codex replaces its history with a summary to free up context.`,
          "Compact Codex",
          "Cancel"
        );
        if (confirm !== "Compact Codex") return;
        const outcome = await vscode.window.withProgress(
          {
            location: vscode.ProgressLocation.Window,
            title: `WAT321: compacting Codex session ${session}`,
          },
          () => compactCodexSession()
        );
        refreshStatusBar();
        const line = `Epic Handshake: ${describeCompactOutcome(outcome)}`;
        if (outcome.kind === "failed") {
          void vscode.window.showWarningMessage(line);
        } else {
          void vscode.window.showInformationMessage(line);
        }
      }
    ),
    vscode.commands.registerCommand(
      "wat321.epicHandshake.deleteCodexSession",
      async () => {
        await deleteCurrentCodexSession(logger);
        refreshStatusBar();
      }
    ),
    vscode.commands.registerCommand(
      "wat321.epicHandshake.deleteAllCodexSessions",
      async () => {
        await deleteAllCodexSessions(logger);
        refreshStatusBar();
      }
    ),
    vscode.commands.registerCommand(
      "wat321.epicHandshake.stageClipboardImage",
      async () => {
        await stageClipboardImageCommand(logger);
      }
    ),
    vscode.commands.registerCommand(
      "wat321.epicHandshake.restartCodexBridge",
      async () => {
        await restartCodexBridge();
      }
    ),
  ];
}
