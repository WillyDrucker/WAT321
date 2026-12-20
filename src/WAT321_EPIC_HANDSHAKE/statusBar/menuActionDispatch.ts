import * as vscode from "vscode";
import { showCodexDefaultsPicker } from "../codexSettings/codexDefaultsPicker";
import {
  discardAllLateReplies,
  showLateRepliesPicker,
} from "./lateReplyPickers";
import type {
  Action,
  ActionContext,
  DispatchAction,
} from "./menuActions";
import { showManageCodexSubmenu } from "./manageCodexSubmenu";
import { showRecoverSessionPicker } from "./recoverSessionPicker";
import { showRepairSessionsPicker } from "../repair/repairSessionsPicker";
import { showOpenCodeSessionsPicker } from "../openCodeSessions/openCodeSessionsPicker";
import {
  isBridgeBusy,
  refusedMidTurn,
  setPaused,
  showLockedMidTurnToast,
} from "../bridgeWindowState";
import type { SessionTarget } from "../../shared/bridge/sessionAliases";
import { clearBridgeErrorState } from "../codexThread/threadRecord";
import { writeCancelFlag } from "../codexTurn/turnFlags";
import {
  applyWaitMode,
  currentWaitMode,
  nextWaitMode,
} from "../codexTurn/waitMode";
import { startWaitModeFlash } from "./waitModeFlash";

/**
 * The one switch every Epic Handshake menu action goes through, from
 * the main menu and its sub-pickers alike. Actions backed by a command
 * run that command, which refuses for itself mid-turn. The others
 * re-check here, because a turn can start between the menu being built
 * and the click. Re-opening the main menu is injected, so this file
 * and the menu builder do not import each other.
 */

interface MenuDispatchDeps {
  reopenMainMenu(): Promise<void>;
}

/** Open the OpenCode or Local session menu, then run the two rows it
 * hands back instead of running itself. */
async function runSessionsMenu(
  target: SessionTarget,
  ctx: ActionContext,
  dispatch: DispatchAction,
  deps: MenuDispatchDeps
): Promise<void> {
  const outcome = await showOpenCodeSessionsPicker(target);
  if (outcome === "back") await deps.reopenMainMenu();
  else if (outcome === "cancel-turn") await dispatch("cancel", ctx);
}

export function createMenuDispatch(deps: MenuDispatchDeps): DispatchAction {
  const dispatch = async (
    action: Action,
    ctx: ActionContext
  ): Promise<void> => {
    switch (action) {
      case "pause":
        setPaused(true);
        break;
      case "resume":
        setPaused(false);
        break;
      case "compact":
        await vscode.commands.executeCommand(
          "wat321.epicHandshake.compactCodexSession"
        );
        break;
      case "reset":
        await vscode.commands.executeCommand(
          "wat321.epicHandshake.resetCodexSession"
        );
        break;
      case "delete":
        await vscode.commands.executeCommand(
          "wat321.epicHandshake.deleteCodexSession"
        );
        break;
      case "delete-all":
        await vscode.commands.executeCommand(
          "wat321.epicHandshake.deleteAllCodexSessions"
        );
        break;
      case "retrieve":
        if (ctx.lateReplies.length === 0) {
          void vscode.window.showInformationMessage(
            "Epic Handshake: inbox is empty. New replies will surface here as they arrive."
          );
        } else {
          await showLateRepliesPicker(ctx.lateReplies, ctx.inFlight, dispatch);
        }
        break;
      case "discard-mail":
        await discardAllLateReplies(ctx.lateReplies);
        break;
      case "recover":
        if (refusedMidTurn()) break;
        if (ctx.ws) {
          await showRecoverSessionPicker(ctx.ws, ctx.inFlight, dispatch);
        }
        break;
      case "clear-error":
        if (ctx.ws) {
          clearBridgeErrorState(ctx.ws);
          void vscode.window.showInformationMessage(
            "Epic Handshake: error state cleared. Widget returns to idle."
          );
        }
        break;
      case "cancel":
        if (!ctx.ws) {
          void vscode.window.showWarningMessage(
            "Epic Handshake: Cancel needs an open workspace folder."
          );
          return;
        }
        // The row is always shown. With no turn to take the sentinel,
        // writing it would cancel the next turn instead.
        if (!isBridgeBusy(ctx.ws)) {
          void vscode.window.showInformationMessage(
            "Epic Handshake: no turn to cancel right now."
          );
          return;
        }
        writeCancelFlag(ctx.ws);
        void vscode.window.showInformationMessage(
          "Epic Handshake: interrupt sent to Codex. Claude gets a \"Cancelled by user\" reply."
        );
        break;
      case "codex-defaults":
        // A change mid-turn would leave the running turn on one set of
        // values while the picker shows another.
        if (isBridgeBusy(ctx.ws)) {
          void vscode.window.showInformationMessage(
            "Epic Handshake: Codex Defaults are locked while a bridge turn is running. They will unlock automatically when the turn finishes."
          );
          break;
        }
        await showCodexDefaultsPicker(dispatch, {
          ws: ctx.ws,
          lateReplies: [],
          inFlight: ctx.inFlight,
        });
        break;
      case "wait-mode-toggle": {
        if (isBridgeBusy(ctx.ws)) {
          void vscode.window.showInformationMessage(
            "Epic Handshake: wait mode is locked while a bridge turn is running. It will unlock automatically when the turn finishes."
          );
          break;
        }
        if (ctx.ws) {
          applyWaitMode(nextWaitMode(currentWaitMode(ctx.ws)), ctx.ws);
          startWaitModeFlash(ctx.ws);
        }
        break;
      }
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
        await runSessionsMenu("opencode", ctx, dispatch, deps);
        break;
      case "manage-local-llm-sessions":
        await runSessionsMenu("local", ctx, dispatch, deps);
        break;
      case "repair-sessions":
        if (refusedMidTurn()) break;
        await showRepairSessionsPicker(ctx.ws);
        break;
      case "restart-bridge":
        await vscode.commands.executeCommand(
          "wat321.epicHandshake.restartCodexBridge"
        );
        void vscode.window.showInformationMessage(
          "Epic Handshake: bridge restarted. The active session resumes on your next prompt."
        );
        break;
    }
  };
  return dispatch;
}
