import { existsSync } from "node:fs";
import type * as vscode from "vscode";
import { setBridgeToastProbes } from "../engine/notifications/toastNotifier";
import { workspaceHash } from "../engine/workspaceHash";
import { currentWorkspacePath, isBridgeBusy } from "./bridgeWindowState";
import { loadBridgeThreadRecordIfExists } from "./codexThread/threadRecord";
import { consumeSuppressCodexToast } from "./codexTurn/turnFlags";
import { returningFlagPath } from "./epicHandshakePaths";

/**
 * Gives the engine's toast notifier its two questions about the bridge:
 * whether a bridge turn is active on a Codex session, and whether one
 * just delivered. Both are asked about the session that completed, so a
 * Codex session the user runs beside the bridge keeps its toasts. The
 * notifier asks through these probes and so never imports this tier.
 */
export function wireBridgeToastProbes(): vscode.Disposable {
  /** The open workspace, when `sessionId` is its bridge session. */
  const bridgeWorkspace = (sessionId: string): string | null => {
    const ws = currentWorkspacePath();
    if (ws === null) return null;
    return loadBridgeThreadRecordIfExists(ws)?.threadId === sessionId ? ws : null;
  };
  setBridgeToastProbes({
    isActive: (sessionId) => {
      const ws = bridgeWorkspace(sessionId);
      return (
        ws !== null &&
        (isBridgeBusy(ws) || existsSync(returningFlagPath(workspaceHash(ws))))
      );
    },
    // Codex's completion event for a bridge turn can land after every
    // turn flag has cleared, and this one-shot flag still catches it.
    consumeCompletion: (sessionId) => {
      const ws = bridgeWorkspace(sessionId);
      return ws !== null && consumeSuppressCodexToast(ws);
    },
  });
  return { dispose: () => setBridgeToastProbes(null) };
}
