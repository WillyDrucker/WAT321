import * as vscode from "vscode";
import type { EventHub } from "../../engine/eventHub";
import type { InboxCoordinator } from "../../engine/inbox/inboxCoordinator";
import { getWidgetPriority, WIDGET } from "../../engine/widgetCatalog";
import type { BridgeStageCoordinator } from "../bridgeStage/bridgeStageCoordinator";
import {
  createInitialRefreshState,
  onClaudeResponseComplete,
  refreshEpicHandshakeItem,
  type RefreshContext,
} from "./epicHandshakeStatusBarRefresh";
import { showMainMenu } from "./mainMenu";

/**
 * The Epic Handshake status bar item: one state glyph that sits between
 * the Claude and Codex session-token widgets and opens the bridge menu
 * on click. This file owns the item, its command, and its event wiring.
 * `epicHandshakeStatusBarRefresh.ts` picks the glyph.
 */

const COMMAND_ID = "wat321.epicHandshake.manage";

export function createEpicHandshakeStatusBarItem(
  context: vscode.ExtensionContext,
  events: EventHub,
  bridgeStage: BridgeStageCoordinator,
  lateReplyInbox: InboxCoordinator
): {
  refresh: (opts: { enabled: boolean; workspacePath: string | null }) => void;
  dispose: () => void;
} {
  const item = vscode.window.createStatusBarItem(
    WIDGET.epicHandshake.id,
    vscode.StatusBarAlignment.Right,
    getWidgetPriority(WIDGET.epicHandshake.slot)
  );
  item.name = "Epic Handshake";
  item.command = COMMAND_ID;
  item.hide();

  // No tooltip is ever assigned. VS Code reshows the hover on every
  // `item.tooltip` reassignment (microsoft/vscode#128887) and again on
  // window focus (microsoft/vscode#293360), so one that updated mid-turn
  // would pop over toasts. The hover falls back to `item.name`, and the
  // menu carries every piece of state.
  const register = vscode.commands.registerCommand(COMMAND_ID, () =>
    showMainMenu()
  );
  context.subscriptions.push(register, item);

  const ctx: RefreshContext = {
    item,
    bridgeStage,
    lateReplyInbox,
    state: createInitialRefreshState(),
  };

  const responseSub = events.on("session.responseComplete", (p) => {
    if (p.provider !== "claude") return;
    onClaudeResponseComplete(ctx.state, lateReplyInbox);
  });

  return {
    refresh: (opts) => refreshEpicHandshakeItem(ctx, opts),
    dispose: () => {
      responseSub.dispose();
      item.dispose();
    },
  };
}
