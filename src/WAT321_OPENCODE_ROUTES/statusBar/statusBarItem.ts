import * as vscode from "vscode";
import type { OutputChannelLogger } from "../../engine/outputChannelLogger";
import { SETTING } from "../../engine/settingsKeys";
import { getWidgetPriority, WIDGET } from "../../engine/widgetCatalog";
import { TpsThrottle } from "../../shared/ui/tpsThrottle";
import {
  hideStatusBarItem,
  refreshStatusBarItem,
  type RefreshContext,
} from "./openCodeStatusBarRefresh";
import { BridgeSessionTokensPoller } from "./sessionTokensPoller";

/**
 * OpenCode Routes status-bar widget factory. Tooltip-only widget
 * (no `item.command` ever set): session and instance management
 * routes through the Epic Handshake dropdown. Render states live in
 * `openCodeStatusBarRefresh.ts`. This file owns the VS Code item and
 * its two timers, which run only while `wat321.enableOpenCode` is on.
 */

const REFRESH_INTERVAL_MS = 1000;

export function createOpenCodeRoutesStatusBarItem(
  context: vscode.ExtensionContext,
  logger: OutputChannelLogger
): { dispose: () => void } {
  const item = vscode.window.createStatusBarItem(
    WIDGET.openCodeRoutes.id,
    vscode.StatusBarAlignment.Right,
    getWidgetPriority(WIDGET.openCodeRoutes.slot)
  );
  item.name = "OpenCode Routes";
  item.hide();

  // The palette's "OpenCode Routes - Show Output".
  const showCommand = vscode.commands.registerCommand(
    "wat321.modelBridge.show",
    () => logger.show()
  );

  const ctx: RefreshContext = {
    item,
    sessionTokensPoller: new BridgeSessionTokensPoller(),
    // Holds the in-flight `@ N/s` suffix to a flat cadence so the
    // heartbeat's sub-second rate updates do not flicker.
    tpsThrottle: new TpsThrottle(),
    state: {},
  };

  // A disabled tier costs nothing: no file read, no fetch, no timer.
  let timer: ReturnType<typeof setInterval> | null = null;
  const followSetting = (): void => {
    const enabled = vscode.workspace
      .getConfiguration("wat321")
      .get<boolean>(SETTING.enableOpenCode, false);
    if (enabled && timer === null) {
      ctx.sessionTokensPoller.start();
      refreshStatusBarItem(ctx);
      timer = setInterval(() => refreshStatusBarItem(ctx), REFRESH_INTERVAL_MS);
    } else if (!enabled && timer !== null) {
      clearInterval(timer);
      timer = null;
      ctx.sessionTokensPoller.stop();
      hideStatusBarItem(ctx);
    }
  };
  followSetting();
  const settingWatcher = vscode.workspace.onDidChangeConfiguration((e) => {
    if (e.affectsConfiguration(`wat321.${SETTING.enableOpenCode}`)) followSetting();
  });

  context.subscriptions.push(showCommand, settingWatcher, item);

  return {
    dispose: (): void => {
      if (timer !== null) clearInterval(timer);
      timer = null;
      ctx.sessionTokensPoller.stop();
      item.dispose();
    },
  };
}
