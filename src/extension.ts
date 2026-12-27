import * as vscode from "vscode";
import { registerBridgeInstall } from "./bridgeInstall";
import { keepServerSettingsCurrent } from "./bridgeInstall/serverSettings";
import { createEngineContext, type EngineContext } from "./engine/engineContext";
import { errorText } from "./engine/errorText";
import { registerHealthCommand } from "./engine/healthCommand";
import {
  dispose as disposeToastProcess,
  resetBootstrapCircuit,
  setHostAppName,
} from "./engine/notifications/windowsToastProcess";
import { activateEpicHandshake } from "./epicHandshake";
import { activateOpenCodeRoutes } from "./openCodeRoutes";
import { followProviderSettings } from "./providerSettings";
import { registerProviders } from "./providerSetup";
import { registerResetCommand } from "./reset/resetCommand";

/** Where VS Code starts WAT321, and where all its parts come together. */

let engine: EngineContext | null = null;

export function activate(context: vscode.ExtensionContext): void {
  if (process.platform === "win32") prepareWindowsToasts(context);

  engine = createEngineContext();
  const { events, providers } = engine;
  // Ahead of everything that has something to report.
  registerHealthCommand(context, engine);
  // The bridge runs these commands while it starts.
  registerBridgeInstall(context);
  keepServerSettingsCurrent(context);
  const epicHandshake = activateEpicHandshake(context, events);
  const openCodeRoutes = activateOpenCodeRoutesSafely(context);
  context.subscriptions.push(
    epicHandshake,
    // The session items show the bridge's turns.
    ...registerProviders(engine, epicHandshake.bridgeStage),
    followProviderSettings(engine)
  );

  registerResetCommand(context, async () => {
    providers.resetAllKickstartEscalation();
    providers.resetAllTokenServices();
    events.emit("engine.reset", {});
    await epicHandshake.resetCleanup();
    await openCodeRoutes?.resetCleanup();
  });
}

export function deactivate(): void {
  disposeToastProcess();
  engine?.providers.disposeAll();
  engine?.events.clear();
}

/** FRICTION: Windows drops a toast from a program it doesn't know and says nothing. So the process that shows
 * them has to know which editor this is. */
function prepareWindowsToasts(context: vscode.ExtensionContext): void {
  setHostAppName(vscode.env.appName);
  // Windows can end that process while the window is in the background, and starting it again there fails.
  let wasFocused = vscode.window.state.focused;
  context.subscriptions.push(
    vscode.window.onDidChangeWindowState(({ focused }) => {
      if (focused && !wasFocused) resetBootstrapCircuit();
      wasFocused = focused;
    })
  );
}

/** Few users have OpenCode, so when it fails, all the rest still starts. */
function activateOpenCodeRoutesSafely(
  context: vscode.ExtensionContext
): ReturnType<typeof activateOpenCodeRoutes> | null {
  try {
    const openCodeRoutes = activateOpenCodeRoutes(context);
    context.subscriptions.push(openCodeRoutes);
    return openCodeRoutes;
  } catch (error) {
    void vscode.window.showWarningMessage(
      `WAT321 OpenCode Routes failed to activate. Usage widgets keep working. (${errorText(error)})`
    );
    return null;
  }
}
