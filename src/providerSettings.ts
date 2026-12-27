import * as vscode from "vscode";
import type { ProviderKey } from "./engine/contracts";
import { setProviderActive } from "./engine/displayMode";
import type { EngineContext } from "./engine/engineContext";
import { errorText } from "./engine/errorText";
import { isNotificationsEnabled } from "./engine/notifications/toastNotifier";
import { SETTING } from "./engine/settingsKeys";

interface ProviderSetting {
  key: ProviderKey;
  /** Turns the provider on. */
  enable: string;
  /** The box for its toasts. */
  notify: string;
}

const PROVIDERS: readonly ProviderSetting[] = [
  { key: "claude", enable: SETTING.enableClaude, notify: SETTING.notificationsClaude },
  { key: "codex", enable: SETTING.enableCodex, notify: SETTING.notificationsCodex },
];

/** What the items look like depends on these. */
const LOOKS = [
  SETTING.displayMode,
  SETTING.usageDisplay,
  SETTING.enableHeatmap,
  SETTING.enableTokensPerSecondCounters,
];

const isTicked = (setting: string): boolean =>
  vscode.workspace.getConfiguration("wat321").get<boolean>(setting, true);

/** Starts the providers that are turned on, and follows the settings from there. */
export function followProviderSettings(engine: EngineContext): vscode.Disposable {
  /** Tells whether the toasts come back after they were off, or only go from one kind to another. */
  let hadNotifications = isNotificationsEnabled();
  for (const { key, enable } of PROVIDERS) {
    if (isTicked(enable)) activateProvider(engine, key);
  }

  return vscode.workspace.onDidChangeConfiguration((change) => {
    const hasChanged = (setting: string): boolean => change.affectsConfiguration(`wat321.${setting}`);
    for (const provider of PROVIDERS) {
      if (hasChanged(provider.enable)) toggleProvider(engine, provider, hadNotifications);
      // The Settings page can't grey a box out, so one that's of no use is unticked again.
      if (hasChanged(provider.notify) && isTicked(provider.notify) && !isTicked(provider.enable)) {
        void tick(provider.notify, false);
      }
    }
    if (LOOKS.some(hasChanged)) engine.providers.rebroadcastAll();
    if (hasChanged(SETTING.statusBarPriority)) {
      // VS Code only asks for it when an item is made.
      void vscode.window.showInformationMessage(
        "Status bar priority changed. Reload the window to apply the new ordering."
      );
    }
    if (!hasChanged(SETTING.notificationsMode)) return;
    const hasNotifications = isNotificationsEnabled();
    for (const { enable, notify } of PROVIDERS) {
      if (!hasNotifications) void tick(notify, false);
      else if (!hadNotifications) void tick(notify, isTicked(enable));
    }
    hadNotifications = hasNotifications;
  });
}

/** False when it failed, which leaves the other provider alone. */
function activateProvider({ providers, events }: EngineContext, key: ProviderKey): boolean {
  try {
    providers.activate(key);
    events.emit("provider.activated", { provider: key });
    return true;
  } catch (error) {
    void vscode.window.showWarningMessage(
      `WAT321 ${key} activation failed. Other widgets keep working. (${errorText(error)})`
    );
    return false;
  }
}

function toggleProvider(engine: EngineContext, { key, enable, notify }: ProviderSetting, hasNotifications: boolean): void {
  const { providers, events } = engine;
  const isOn = isTicked(enable);
  if (isOn === providers.isActive(key)) return;
  if (isOn) {
    if (activateProvider(engine, key) && hasNotifications) void tick(notify, true);
    return;
  }
  providers.deactivate(key);
  events.emit("provider.deactivated", { provider: key });
  // What follows the connection is gone by now, so this is said here.
  setProviderActive(key, false);
  providers.rebroadcastAll();
  void tick(notify, false);
}

async function tick(setting: string, value: boolean): Promise<void> {
  try {
    await vscode.workspace.getConfiguration("wat321").update(setting, value, vscode.ConfigurationTarget.Global);
  } catch {
    // The settings can't be written, so the box stays as it is.
  }
}
