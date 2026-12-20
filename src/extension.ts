import * as vscode from "vscode";
import { registerProviders } from "./bootstrap";
import { setProviderActive } from "./engine/displayMode";
import type { ProviderKey } from "./engine/contracts";
import type { EngineContext } from "./engine/engineContext";
import { createEngineContext } from "./engine/engineContext";
import { registerHealthCommand } from "./engine/healthCommand";
import { SETTING } from "./engine/settingsKeys";
import { isNotificationsEnabled } from "./engine/notifications/toastNotifier";
import {
  dispose as disposeToastProcess,
  resetBootstrapCircuit,
  setHostAppName,
} from "./engine/notifications/windowsToastProcess";
import { registerResetCommand } from "./shared/resetCommand";
import { registerBridgeConfigWriter } from "./WAT321_MCP_SERVER";
import { registerUnifiedBridgeCommands } from "./WAT321_MCP_SERVER/installer";
import { activateEpicHandshake } from "./WAT321_EPIC_HANDSHAKE";
import { activateOpenCodeRoutes } from "./WAT321_OPENCODE_ROUTES";

/**
 * Extension entry point. Builds the engine context, activates the tool
 * tiers and the two providers, and follows the settings that turn a
 * provider or its notifications on and off.
 */

let ctx: EngineContext | null = null;
/** Whether notifications were on at the last look, which tells turning
 * them back on from Off apart from a switch between two active modes. */
let notificationsWereOn = true;

export function activate(context: vscode.ExtensionContext) {
  if (process.platform === "win32") {
    // Constraint: Windows drops a toast sent under an unregistered app
    // id and logs nothing, so the toast process is told which editor
    // this is and looks the id up by that name.
    setHostAppName(vscode.env.appName);
    // The toast process can be reaped while the window is in the
    // background, and restarts that fail there trip its breaker.
    // Regaining focus ends the cooldown so the next toast gets a spawn.
    let lastFocused = vscode.window.state.focused;
    context.subscriptions.push(
      vscode.window.onDidChangeWindowState((s) => {
        if (s.focused && !lastFocused) resetBootstrapCircuit();
        lastFocused = s.focused;
      })
    );
  }

  ctx = createEngineContext();
  // Before any provider or tool starts, so the health report holds the
  // transitions of this boot too.
  registerHealthCommand(context, () => ctx);

  // Epic Handshake's activation runs the install or the uninstall
  // command, so the commands register first.
  registerUnifiedBridgeCommands(context);
  registerBridgeConfigWriter(context);

  // Epic Handshake comes before the providers: the session-token
  // widgets are constructed with its bridge-stage reader.
  const epicHandshake = activateEpicHandshake(context, ctx.events);
  context.subscriptions.push(epicHandshake);

  // OpenCode Routes is opt-in and the usage widgets are not, so a
  // failure here is reported and the rest of activation goes on.
  let openCodeRoutes: ReturnType<typeof activateOpenCodeRoutes> | null = null;
  try {
    openCodeRoutes = activateOpenCodeRoutes(context);
    context.subscriptions.push(openCodeRoutes);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    void vscode.window.showWarningMessage(
      `WAT321 OpenCode Routes failed to activate. Usage widgets keep working. (${msg})`
    );
  }

  context.subscriptions.push(
    ...registerProviders(ctx, epicHandshake.bridgeStage)
  );

  const config = vscode.workspace.getConfiguration("wat321");
  notificationsWereOn = isNotificationsEnabled();

  if (config.get<boolean>(SETTING.enableClaude, true)) {
    activateProviderSafely(ctx, "claude");
  }
  if (config.get<boolean>(SETTING.enableCodex, true)) {
    activateProviderSafely(ctx, "codex");
  }
  context.subscriptions.push(
    vscode.workspace.onDidChangeConfiguration((e) => handleConfigChange(e))
  );

  // The hook runs before the disk wipe. Epic Handshake's cleanup takes
  // the bridge out of Claude, so no MCP entry outlives the reset.
  registerResetCommand(context, async () => {
    ctx?.providers.resetAllKickstartEscalation();
    ctx?.providers.resetAllTokenServices();
    ctx?.events.emit("engine.reset", {});
    await epicHandshake.resetCleanup();
    if (openCodeRoutes) await openCodeRoutes.resetCleanup();
  });
}

export function deactivate() {
  disposeToastProcess();
  if (!ctx) return;
  ctx.providers.disposeAll();
  ctx.events.clear();
}

function handleConfigChange(e: vscode.ConfigurationChangeEvent): void {
  if (!ctx) return;
  const config = vscode.workspace.getConfiguration("wat321");

  toggleProvider(e, config, "claude", SETTING.enableClaude, SETTING.notificationsClaude);
  toggleProvider(e, config, "codex", SETTING.enableCodex, SETTING.notificationsCodex);

  // Constraint: the Settings page cannot grey out a checkbox, so a
  // notification box ticked for a disabled provider is unticked here.
  // The page may not repaint the box, but the stored value is right.
  rejectNotificationIfDisabled(e, config, SETTING.notificationsClaude, SETTING.enableClaude);
  rejectNotificationIfDisabled(e, config, SETTING.notificationsCodex, SETTING.enableCodex);

  if (
    e.affectsConfiguration(`wat321.${SETTING.displayMode}`) ||
    e.affectsConfiguration(`wat321.${SETTING.usageDisplay}`) ||
    e.affectsConfiguration(`wat321.${SETTING.enableHeatmap}`) ||
    e.affectsConfiguration(`wat321.${SETTING.enableTokensPerSecondCounters}`)
  ) {
    ctx.providers.rebroadcastAll();
  }

  // Constraint: VS Code reads a status bar item's priority once, when
  // the item is created, so a new value needs a window reload.
  if (e.affectsConfiguration(`wat321.${SETTING.statusBarPriority}`)) {
    void vscode.window.showInformationMessage(
      "Status bar priority changed. Reload the window to apply the new ordering."
    );
  }

  // Off unticks both provider boxes, and coming back from Off ticks
  // each enabled provider's box again. A switch between two active
  // modes leaves the boxes as the user set them.
  if (e.affectsConfiguration(`wat321.${SETTING.notificationsMode}`)) {
    const on = isNotificationsEnabled();
    if (!on) {
      void safeUpdate(config, SETTING.notificationsClaude, false);
      void safeUpdate(config, SETTING.notificationsCodex, false);
    } else if (!notificationsWereOn) {
      void safeUpdate(
        config,
        SETTING.notificationsClaude,
        config.get<boolean>(SETTING.enableClaude, true)
      );
      void safeUpdate(
        config,
        SETTING.notificationsCodex,
        config.get<boolean>(SETTING.enableCodex, true)
      );
    }
    notificationsWereOn = on;
  }
}

/** Activate a provider and report a failure without throwing, so one
 * provider's fault cannot abort activation or the settings handler and
 * leave the other provider's widgets registered but hidden. */
function activateProviderSafely(ctx: EngineContext, key: ProviderKey): boolean {
  try {
    ctx.providers.activate(key);
    ctx.events.emit("provider.activated", { provider: key });
    return true;
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    void vscode.window.showWarningMessage(
      `WAT321 ${key} activation failed. Other widgets keep working. (${msg})`
    );
    return false;
  }
}

/** Follow one provider's enable setting: bring its group up or down and
 * keep its notification box in step. */
function toggleProvider(
  e: vscode.ConfigurationChangeEvent,
  config: vscode.WorkspaceConfiguration,
  key: ProviderKey,
  enableKey: string,
  notificationKey: string
): void {
  if (!ctx || !e.affectsConfiguration(`wat321.${enableKey}`)) return;
  const enabled = config.get<boolean>(enableKey, true);
  if (enabled && !ctx.providers.isActive(key)) {
    if (activateProviderSafely(ctx, key) && notificationsWereOn) {
      void safeUpdate(config, notificationKey, true);
    }
  } else if (!enabled && ctx.providers.isActive(key)) {
    ctx.providers.deactivate(key);
    ctx.events.emit("provider.deactivated", { provider: key });
    // The connectivity watcher went with the group, so the display
    // mode's flag is cleared here.
    setProviderActive(key, false);
    ctx.providers.rebroadcastAll();
    void safeUpdate(config, notificationKey, false);
  }
}

/** Untick a notification box whose provider is disabled. */
function rejectNotificationIfDisabled(
  e: vscode.ConfigurationChangeEvent,
  config: vscode.WorkspaceConfiguration,
  notificationKey: string,
  enableKey: string
): void {
  if (!e.affectsConfiguration(`wat321.${notificationKey}`)) return;
  if (
    config.get<boolean>(notificationKey, true) &&
    !config.get<boolean>(enableKey, true)
  ) {
    void safeUpdate(config, notificationKey, false);
  }
}

/** Write a setting at Global scope. A scope that refuses the write is
 * left as it is. */
async function safeUpdate(
  config: vscode.WorkspaceConfiguration,
  key: string,
  value: unknown
): Promise<void> {
  try {
    await config.update(key, value, vscode.ConfigurationTarget.Global);
  } catch {
    // read-only or scope rejected
  }
}
