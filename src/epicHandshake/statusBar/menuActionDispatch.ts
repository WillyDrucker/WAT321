import * as vscode from "vscode";
import { openWorkspaceId } from "../../engine/openWorkspace";
import { pickedWaitMode, pickWaitMode } from "../../shared/bridge/bridgeFlags";
import type { SessionTarget } from "../../shared/bridge/sessionAliases";
import { isBridgeBusy, refusedMidTurn, setPaused, showLockedMidTurnToast } from "../bridgeWindowState";
import { showCodexSettingsPicker } from "../codexSettings/codexSettingsPicker";
import { clearBridgeErrorState } from "../codexThread/threadRecord";
import { writeCancelFlag } from "../codexTurn/turnFlags";
import { nextWaitMode } from "../codexTurn/waitMode";
import { showOpenCodeSessionsPicker } from "../openCodeSessions/openCodeSessionsPicker";
import { showRepairSessionsPicker } from "../repair/repairSessionsPicker";
import { discardAllLateReplies, showLateRepliesPicker } from "./lateReplyPickers";
import { showManageCodexSubmenu } from "./manageCodexSubmenu";
import type { ActionContext, DispatchAction } from "./menuActions";
import { showRecoverSessionPicker } from "./recoverSessionPicker";
import { startWaitModeFlash } from "./waitModeFlash";

/**
 * Runs what's picked in any of the bridge's menus. A command refuses for itself while a turn runs. The
 * others are checked here once more, since a turn can start while the menu is open.
 */

interface MenuDispatchDeps {
  /** Handed in, so that this file and the main menu don't import each other. */
  reopenMainMenu(): Promise<void>;
}

function inform(message: string): void {
  void vscode.window.showInformationMessage(`Epic Handshake: ${message}`);
}

export function createMenuDispatch(deps: MenuDispatchDeps): DispatchAction {
  const command = (name: string): Thenable<unknown> => vscode.commands.executeCommand(`wat321.epicHandshake.${name}`);

  /** The sessions menu hands back the two rows it doesn't run itself. */
  const openSessionsMenu = async (target: SessionTarget, ctx: ActionContext): Promise<void> => {
    const outcome = await showOpenCodeSessionsPicker(target);
    if (outcome === "back") await deps.reopenMainMenu();
    else if (outcome === "cancel-turn") await dispatch("cancel", ctx);
  };

  const dispatch: DispatchAction = async (action, ctx) => {
    switch (action) {
      case "pause":
        setPaused(true);
        break;
      case "resume":
        setPaused(false);
        break;
      case "compact":
        await command("compactCodexSession");
        break;
      case "reset":
        await command("resetCodexSession");
        break;
      case "delete":
        await command("deleteCodexSession");
        break;
      case "delete-all":
        await command("deleteAllCodexSessions");
        break;
      case "retrieve":
        if (ctx.lateReplies.length > 0) await showLateRepliesPicker(ctx.lateReplies, ctx.inFlight, dispatch);
        else inform("inbox is empty. New replies will surface here as they arrive.");
        break;
      case "discard-mail":
        await discardAllLateReplies(ctx.lateReplies);
        break;
      case "recover":
        if (ctx.ws !== null && !refusedMidTurn()) await showRecoverSessionPicker(ctx.ws, ctx.inFlight, dispatch);
        break;
      case "clear-error":
        if (ctx.ws === null) break;
        clearBridgeErrorState(ctx.ws);
        inform("error state cleared. Widget returns to idle.");
        break;
      case "cancel":
        cancelTurn(ctx.ws);
        break;
      case "codex-settings":
        if (isBridgeBusy(ctx.ws)) {
          inform("Codex Model Settings are locked while a bridge turn is running. They will unlock automatically when the turn finishes.");
        } else {
          await showCodexSettingsPicker(dispatch, { ws: ctx.ws, lateReplies: [], inFlight: ctx.inFlight });
        }
        break;
      case "wait-mode-toggle":
        if (isBridgeBusy(ctx.ws)) {
          inform("wait mode is locked while a bridge turn is running. It will unlock automatically when the turn finishes.");
        } else if (ctx.ws !== null) {
          pickWaitMode(openWorkspaceId(), nextWaitMode(pickedWaitMode(openWorkspaceId())));
          startWaitModeFlash(ctx.ws);
        }
        break;
      case "in-flight-locked":
        showLockedMidTurnToast();
        break;
      case "in-flight-info":
      case "back":
        await deps.reopenMainMenu();
        break;
      case "manage-sessions":
        await showManageCodexSubmenu(ctx.ws, dispatch);
        break;
      case "manage-opencode-sessions":
        await openSessionsMenu("opencode", ctx);
        break;
      case "manage-local-llm-sessions":
        await openSessionsMenu("local", ctx);
        break;
      case "repair-sessions":
        if (!refusedMidTurn()) await showRepairSessionsPicker(ctx.ws);
        break;
      case "restart-bridge":
        await command("restartCodexBridge");
        inform("bridge restarted. The active session resumes on your next prompt.");
        break;
    }
  };
  return dispatch;
}

/** The row is always there. With no turn to take the flag, it would cancel the next one. */
function cancelTurn(ws: string | null): void {
  if (ws === null) {
    void vscode.window.showWarningMessage("Epic Handshake: Cancel needs an open workspace folder.");
  } else if (!isBridgeBusy(ws)) {
    inform("no Codex turn to cancel right now.");
  } else {
    writeCancelFlag(ws);
    inform("interrupt sent to Codex. Claude gets a \"Cancelled by user\" reply.");
  }
}
