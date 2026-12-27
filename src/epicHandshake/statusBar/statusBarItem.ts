import * as vscode from "vscode";
import type { EventHub } from "../../engine/eventHub";
import type { LateReplyCounter } from "../../engine/mailbox/lateReplyCounter";
import { openWorkspacePath } from "../../engine/openWorkspace";
import { getWidgetPriority, WIDGET } from "../../engine/widgetCatalog";
import { StatusBarPainter } from "../../shared/ui/statusBarPainter";
import type { BridgeStageCoordinator } from "../bridgeStage/bridgeStageCoordinator";
import { ItemIcon } from "./itemIcon";
import { showMainMenu } from "./mainMenu";

const COMMAND_ID = "wat321.epicHandshake.manage";

/** The bridge's item on the status bar: one icon between Claude's and Codex's session, and the menu on a click. */
export class EpicHandshakeStatusBarItem implements vscode.Disposable {
  private readonly painter: StatusBarPainter;
  private readonly icon: ItemIcon;
  private readonly disposables: vscode.Disposable[];

  constructor(events: EventHub, bridgeStage: BridgeStageCoordinator, lateReplies: LateReplyCounter) {
    this.icon = new ItemIcon(bridgeStage, lateReplies);
    // FRICTION: it has no tooltip on purpose. VS Code opens a hover again whenever its text changes and each
    // time the window gets the focus, so one that changes in a turn pops up over notifications.
    const item = vscode.window.createStatusBarItem(
      WIDGET.epicHandshake.id,
      vscode.StatusBarAlignment.Right,
      getWidgetPriority(WIDGET.epicHandshake.slot)
    );
    item.name = "Epic Handshake";
    item.command = COMMAND_ID;
    this.painter = new StatusBarPainter(item);
    this.disposables = [
      item,
      vscode.commands.registerCommand(COMMAND_ID, () => showMainMenu()),
      events.on("session.responseComplete", ({ provider }) => {
        if (provider === "claude") this.icon.onClaudeResponseComplete();
      }),
    ];
  }

  refresh(isEnabled: boolean): void {
    if (isEnabled) this.painter.paint(this.icon.pick(openWorkspacePath()));
    else this.painter.hide();
  }

  dispose(): void {
    for (const disposable of this.disposables) disposable.dispose();
  }
}
