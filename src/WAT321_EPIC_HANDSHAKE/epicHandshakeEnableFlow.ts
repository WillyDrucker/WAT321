import { existsSync, unlinkSync } from "node:fs";
import * as vscode from "vscode";
import { workspaceHash } from "../engine/workspaceHash";
import { SETTING } from "../engine/settingsKeys";
import { resetCliResolverCache } from "../shared/providers/cliResolver";
import {
  isClaudeAvailable,
  isCodexAvailable,
  isOpenCodeAvailable,
} from "./cliAvailability";
import { pausedFlagPath } from "./epicHandshakePaths";
import { applyWaitMode, currentWaitMode } from "./codexTurn/waitMode";

/**
 * What happens when the Epic Handshake setting flips: the CLI checks,
 * the bridge registration, and the dispatcher start or stop. A flow
 * that cannot finish turns the setting back off with a plain warning,
 * so the setting never claims a bridge that is not running.
 */

interface EnableFlowDeps {
  logger: { info: (msg: string) => void; warn: (msg: string) => void };
  startBridge: () => Promise<void>;
  stopBridge: () => Promise<void>;
}

/** The watch on the bridge's settings, with the one thing a caller
 * outside it has to tell it. */
export interface EnableSettingWatch extends vscode.Disposable {
  /** The bridge was stopped and unregistered by something other than a
   * settings change, as a reset does. The setting going off right
   * after then has nothing left to do. */
  markStopped(): void;
}

/** The provider switches the bridge depends on. */
const PROVIDER_SETTINGS = [
  SETTING.enableClaude,
  SETTING.enableCodex,
  SETTING.enableOpenCode,
];

export function isEpicHandshakeEnabled(): boolean {
  return (
    vscode.workspace
      .getConfiguration("wat321")
      .get<boolean>(SETTING.epicHandshakeEnabled, false) === true
  );
}

/** The bridge needs Claude and at least one of Codex and OpenCode
 * turned on in WAT321's own settings. */
export function epicHandshakeProvidersPresent(): boolean {
  const cfg = vscode.workspace.getConfiguration("wat321");
  const claudeOn = cfg.get<boolean>(SETTING.enableClaude, true) === true;
  const codexOn = cfg.get<boolean>(SETTING.enableCodex, true) === true;
  const openCodeOn = cfg.get<boolean>(SETTING.enableOpenCode, false) === true;
  return claudeOn && (codexOn || openCodeOn);
}

/** Re-run the install for a bridge already on at activation, so an
 * upgraded extension lands its scripts and a current MCP entry with no
 * toggle. An install that finds everything current changes nothing. */
export function refreshBridgeInstall(): void {
  vscode.commands.executeCommand("wat321.bridge.installUnified").then(undefined, () => {
    // best-effort: the failure is in the Bridge output channel
  });
}

/** Turn the setting off and say which providers are missing. */
export async function unflipForMissingProvider(): Promise<void> {
  await vscode.workspace
    .getConfiguration("wat321")
    .update(SETTING.epicHandshakeEnabled, false, vscode.ConfigurationTarget.Global);
  void vscode.window.showWarningMessage(
    "Epic Handshake needs Claude plus Codex and/or OpenCode enabled in WAT321 settings. Turn one of those backends on, then try again."
  );
}

/** Turn the setting off after a failed enable, with the reason. */
async function unflipAndWarn(message: string): Promise<void> {
  void vscode.window.showWarningMessage(message);
  try {
    await vscode.workspace
      .getConfiguration("wat321")
      .update(
        SETTING.epicHandshakeEnabled,
        false,
        vscode.ConfigurationTarget.Global
      );
  } catch {
    // best-effort
  }
}

/** The setting just turned on: check the CLIs, register the bridge
 * with Claude, start the dispatcher. True once the dispatcher runs. */
function runEnableFlow(deps: EnableFlowDeps): Thenable<boolean> {
  return vscode.window.withProgress(
    {
      location: vscode.ProgressLocation.Notification,
      title: "Setting up Epic Handshake",
      cancellable: false,
    },
    async (progress) => {
      // A CLI installed since the last probe has to be found now, not
      // answered from the cached "missing".
      resetCliResolverCache();
      progress.report({ message: "checking Claude Code install..." });
      const claudeAvailable = await isClaudeAvailable();
      if (!claudeAvailable) {
        await unflipAndWarn(
          "Epic Handshake needs the Claude Code CLI. Either install the Claude Code VS Code extension from the Marketplace, or install the standalone CLI (claude.ai/code), then re-enable."
        );
        return false;
      }

      // One backend is enough, counted only when its WAT321 setting is
      // on. A dispatch to the missing one reports that it is not there.
      progress.report({ message: "checking backend installs..." });
      const cfg = vscode.workspace.getConfiguration("wat321");
      const [codexAvailable, openCodeAvailable] = await Promise.all([
        cfg.get<boolean>(SETTING.enableCodex, true) === true && isCodexAvailable(),
        cfg.get<boolean>(SETTING.enableOpenCode, false) === true && isOpenCodeAvailable(),
      ]);
      if (!codexAvailable && !openCodeAvailable) {
        await unflipAndWarn(
          "Epic Handshake needs a backend that is turned on in WAT321 settings and installed: the Codex CLI, or OpenCode 2 or newer (https://opencode.ai). Install or turn one on, then re-enable."
        );
        return false;
      }

      // The probes take seconds. A setting turned back off meanwhile
      // wins, and the disable queued behind this flow tidies up.
      if (!isEpicHandshakeEnabled()) return false;

      progress.report({ message: "registering bridge channel..." });
      try {
        // Writes the `.mcp.json` entry in place, or registers through
        // the claude CLI when no folder is open.
        await vscode.commands.executeCommand("wat321.bridge.installUnified");
      } catch (err) {
        await unflipAndWarn(
          `Epic Handshake could not register the unified bridge: ${
            err instanceof Error ? err.message : String(err)
          }. Check the WAT321: Bridge output channel for details.`
        );
        return false;
      }

      progress.report({ message: "starting dispatcher..." });
      seedDefaultWaitMode();
      await deps.startBridge();

      void vscode.window.showInformationMessage(
        'Epic Handshake is ready. Send a prompt to Codex using natural language like "Review your findings with Codex..." to use. New sessions work automatically, active sessions will have to be restarted. Note: Resuming existing Claude sessions counts towards usage.'
      );
      return true;
    }
  );
}

/** The setting just turned off: stop the dispatcher, remove the bridge
 * from Claude, and clear this workspace's pause so a later enable
 * starts active. */
async function runDisableFlow(deps: EnableFlowDeps): Promise<void> {
  await deps.stopBridge();
  try {
    await vscode.commands.executeCommand("wat321.bridge.uninstallUnified");
  } catch {
    // best-effort
  }
  try {
    const ws = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
    if (ws) {
      const path = pausedFlagPath(workspaceHash(ws));
      if (existsSync(path)) unlinkSync(path);
    }
  } catch {
    // best-effort
  }
  void vscode.window.showInformationMessage("Epic Handshake disabled.");
}

/** Watch the settings the bridge depends on. Turning off a provider it
 * needs turns the bridge off too, so it is never left half-wired.
 * Changes are applied one at a time, each against the settings as they
 * stand when its turn comes, so switching the bridge off while an
 * enable is still probing cannot leave it running. */
export function watchEnableSetting(deps: EnableFlowDeps): EnableSettingWatch {
  /** What the last flow left: true for a running bridge, false for a
   * stopped one, null before the first flow and after an enable that
   * did not finish. */
  let running: boolean | null = null;
  let settingFlipped = false;
  let queued = false;
  let disposed = false;
  let chain: Promise<void> = Promise.resolve();

  const apply = async (): Promise<void> => {
    const flipped = settingFlipped;
    settingFlipped = false;
    const wanted = isEpicHandshakeEnabled();
    if (wanted && !epicHandshakeProvidersPresent()) {
      // The change this writes comes back here as the disable.
      await unflipForMissingProvider();
      return;
    }
    if (!flipped || wanted === running) return;
    if (wanted) {
      running = (await runEnableFlow(deps)) ? true : null;
    } else {
      await runDisableFlow(deps);
      running = false;
    }
  };

  const listener = vscode.workspace.onDidChangeConfiguration((e) => {
    const flipped = e.affectsConfiguration(`wat321.${SETTING.epicHandshakeEnabled}`);
    if (
      !flipped &&
      !PROVIDER_SETTINGS.some((key) => e.affectsConfiguration(`wat321.${key}`))
    ) {
      return;
    }
    settingFlipped ||= flipped;
    // One queued pass answers for every change that lands before it runs.
    if (queued) return;
    queued = true;
    chain = chain.then(async () => {
      queued = false;
      if (disposed) return;
      try {
        await apply();
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        deps.logger.warn(`bridge setting change not applied: ${msg}`);
      }
    });
  });

  return {
    dispose: () => {
      disposed = true;
      listener.dispose();
    },
    markStopped: () => {
      running = false;
    },
  };
}

/** Give a workspace with no wait-mode flag the Adaptive default. A flag
 * already on disk is the user's choice and is left alone. */
export function seedDefaultWaitMode(): void {
  try {
    const ws = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
    if (!ws) return;
    if (currentWaitMode(ws) !== "standard") return;
    applyWaitMode("adaptive", ws);
  } catch {
    // best-effort
  }
}
