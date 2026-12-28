import * as vscode from "vscode";
import { errorText } from "../engine/errorText";
import { openWorkspaceId, openWorkspacePath } from "../engine/openWorkspace";
import type { OutputChannelLogger } from "../engine/outputChannelLogger";
import { SETTING } from "../engine/settingsKeys";
import { pickedWaitMode, pickWaitMode, setBridgePaused } from "../shared/bridge/bridgeFlags";
import { resetCliResolverCache } from "../shared/providers/cliResolver";
import { isClaudeAvailable, isCodexAvailable, isOpenCodeAvailable } from "./cliAvailability";
import { START_WAIT_MODE } from "./codexTurn/waitMode";
import {
  enabledProviders,
  hasProvidersForBridge,
  isEpicHandshakeEnabled,
  PROVIDER_SETTINGS,
  setEpicHandshakeEnabled,
} from "./epicHandshakeSetting";

/**
 * What turning the bridge on and off does: look for the CLIs, tell Claude about the bridge, start or stop
 * this side of it. What can't finish turns the setting back off, so it never says more than is true.
 */

interface EnableFlowDeps {
  logger: Pick<OutputChannelLogger, "warn">;
  startBridge: () => void;
  stopBridge: () => Promise<void>;
}

export interface EnableSettingWatch extends vscode.Disposable {
  /** For a reset, which stops the bridge itself and then turns the setting off. */
  markStopped(): void;
}

/** Turned on and installed. Finding out takes seconds, so one that was turned off meanwhile doesn't count. */
async function hasInstalledBackend(): Promise<boolean> {
  const asked = enabledProviders();
  const [codex, openCode] = await Promise.all([asked.codex && isCodexAvailable(), asked.openCode && isOpenCodeAvailable()]);
  const now = enabledProviders();
  return (codex && now.codex) || (openCode && now.openCode);
}

/** For a bridge that's on already when a window opens, so an update of the extension brings its own server. */
export function refreshBridgeInstall(): void {
  vscode.commands.executeCommand("wat321.bridge.installUnified").then(undefined, () => {
    // The Bridge output says why.
  });
}

async function turnOff(why: string): Promise<void> {
  void vscode.window.showWarningMessage(why);
  try {
    await setEpicHandshakeEnabled(false);
  } catch {
    // VS Code can't write the settings, and says so itself.
  }
}

export function turnOffWithoutProvider(): Promise<void> {
  return turnOff(
    "Epic Handshake needs Claude plus Codex and/or OpenCode enabled in WAT321 settings. Turn one of those backends on, then try again."
  );
}

/** True once the bridge runs. */
async function turnOn(deps: EnableFlowDeps, say: (message: string) => void): Promise<boolean> {
  // One that was installed a moment ago has to be found.
  resetCliResolverCache();
  say("checking Claude Code install...");
  if (!(await isClaudeAvailable())) {
    await turnOff(
      "Epic Handshake needs the Claude Code CLI. Either install the Claude Code VS Code extension from the Marketplace, or install the standalone CLI (claude.ai/code), then re-enable."
    );
    return false;
  }
  say("checking backend installs...");
  if (!(await hasInstalledBackend())) {
    await turnOff(
      "Epic Handshake needs a backend that is turned on in WAT321 settings and installed: the Codex CLI, or OpenCode 2 or newer (https://opencode.ai). Install or turn one on, then re-enable."
    );
    return false;
  }
  // Turned off again meanwhile. That change is next in the queue and tidies up.
  if (!isEpicHandshakeEnabled()) return false;

  say("registering bridge channel...");
  try {
    await vscode.commands.executeCommand("wat321.bridge.installUnified");
  } catch (err) {
    await turnOff(
      `Epic Handshake could not register the unified bridge: ${errorText(err)}. Check the WAT321: Bridge output channel for details.`
    );
    return false;
  }
  say("starting dispatcher...");
  // One that's picked already stays.
  if (openWorkspacePath() !== null && pickedWaitMode(openWorkspaceId()) === "standard") pickWaitMode(openWorkspaceId(), START_WAIT_MODE);
  deps.startBridge();
  void vscode.window.showInformationMessage(
    'Epic Handshake is ready. Send a prompt to Codex using natural language like "Review your findings with Codex..." to use. New sessions work automatically, active sessions will have to be restarted. Note: Resuming existing Claude sessions counts towards usage.'
  );
  return true;
}

async function runDisableFlow(deps: EnableFlowDeps): Promise<void> {
  await deps.stopBridge();
  try {
    await vscode.commands.executeCommand("wat321.bridge.uninstallUnified");
  } catch {
    // The Bridge output says why.
  }
  setBridgePaused(openWorkspaceId(), false);
  void vscode.window.showInformationMessage("Epic Handshake disabled.");
}

/**
 * Follows the setting, and the ones for the providers it needs. One change at a time, each by the settings
 * as they are when it's its turn, so one that's turned off while it still starts can't stay on.
 */
export function watchEnableSetting(deps: EnableFlowDeps): EnableSettingWatch {
  /** What the last change left. Null before the first, and after a start that didn't work out. */
  let isRunning: boolean | null = null;
  let hasFlipped = false;
  let isQueued = false;
  let isDisposed = false;
  let queue: Promise<void> = Promise.resolve();

  const apply = async (): Promise<void> => {
    const flipped = hasFlipped;
    hasFlipped = false;
    const isWanted = isEpicHandshakeEnabled();
    // That turns the setting off, which comes back here as the next change.
    if (isWanted && !hasProvidersForBridge()) return turnOffWithoutProvider();
    if (!flipped || isWanted === isRunning) return;
    if (!isWanted) {
      await runDisableFlow(deps);
      isRunning = false;
      return;
    }
    const isOn = await vscode.window.withProgress(
      { location: vscode.ProgressLocation.Notification, title: "Setting up Epic Handshake", cancellable: false },
      (progress) => turnOn(deps, (message) => progress.report({ message }))
    );
    isRunning = isOn ? true : null;
  };

  const listener = vscode.workspace.onDidChangeConfiguration((change) => {
    const flipped = change.affectsConfiguration(`wat321.${SETTING.epicHandshakeEnabled}`);
    if (!flipped && !PROVIDER_SETTINGS.some((key) => change.affectsConfiguration(`wat321.${key}`))) return;
    hasFlipped ||= flipped;
    // One that waits looks at the settings when it's its turn, so it's enough for all that change until then.
    if (isQueued) return;
    isQueued = true;
    queue = queue.then(async () => {
      isQueued = false;
      if (isDisposed) return;
      try {
        await apply();
      } catch (err) {
        deps.logger.warn(`bridge setting change not applied: ${errorText(err)}`);
      }
    });
  });

  return {
    dispose: () => {
      isDisposed = true;
      listener.dispose();
    },
    markStopped: () => {
      isRunning = false;
    },
  };
}
