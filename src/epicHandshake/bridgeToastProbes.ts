import { existsSync } from "node:fs";
import type * as vscode from "vscode";
import { openWorkspacePath } from "../engine/openWorkspace";
import { setBridgeToastProbes } from "../engine/notifications/toastNotifier";
import { workspaceHash } from "../engine/workspaceHash";
import { isBridgeBusy } from "./bridgeWindowState";
import { loadBridgeThreadRecordIfExists } from "./codexThread/threadRecord";
import { consumeSuppressCodexToast } from "./codexTurn/turnFlags";
import { returningFlagPath } from "../engine/mailbox/returningFlag";

/**
 * Tells the notifications which of Codex's finished turns were the bridge's own, since Claude shows those.
 * Codex sessions the user runs beside it keep their notifications.
 */
export function wireBridgeToastProbes(): vscode.Disposable {
  /** The project, when this is its bridge session. */
  const bridgeWorkspace = (sessionId: string): string | null => {
    const ws = openWorkspacePath();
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
    // Codex can tell of its turn after every sign of it is gone.
    consumeCompletion: (sessionId) => {
      const ws = bridgeWorkspace(sessionId);
      return ws !== null && consumeSuppressCodexToast(ws);
    },
  });
  return { dispose: () => setBridgeToastProbes(null) };
}
