import * as vscode from "vscode";
import type { EventHub } from "../engine/eventHub";
import { registerHealthSection } from "../engine/healthCommand";
import { InboxCoordinator } from "../engine/inbox/inboxCoordinator";
import { BridgeStageCoordinator } from "./bridgeStage/bridgeStageCoordinator";
import { wireBridgeToastProbes } from "./bridgeToastProbes";
import { CodexDispatcher } from "./codexTurn/codexDispatcher";
import { registerEpicHandshakeCommands } from "./commandRegistration";
import {
  epicHandshakeProvidersPresent,
  isEpicHandshakeEnabled,
  refreshBridgeInstall,
  seedDefaultWaitMode,
  unflipForMissingProvider,
  watchEnableSetting,
  type EnableSettingWatch,
} from "./epicHandshakeEnableFlow";
import { appendEpicHandshakeHealth } from "./epicHandshakeHealth";
import { createEpicHandshakeLogger } from "./epicHandshakeLogger";
import {
  clearStaleRuntimeFiles,
  migrateLegacyEnvelopes,
} from "./repair/legacyMigration";
import { wipeWorkspaceEpicHandshakeState } from "./repair/resetWipe";
import {
  clearClipboardStaging,
  sweepStaleClipboardStages,
} from "./stageClipboardImage";
import { extractStageClipboardScript } from "./stageClipboardInstaller";
import { createEpicHandshakeStatusBarItem } from "./statusBar/statusBarItem";
import { clearBridgeRuntimeFlags, writeCancelFlag } from "./codexTurn/turnFlags";

/**
 * Epic Handshake tier entry: the bridge that lets a Claude session ask
 * Codex. Enabling it registers the WAT321 MCP server with Claude, and
 * this side watches the Codex inbox, runs each prompt on `codex
 * app-server`, and writes the reply where the MCP server delivers it.
 * This file owns the tier's lifecycle: activation, the bridge start and
 * stop, restart, and reset.
 */

/** How long a restart waits between asking the running turn to cancel
 * and killing the app-server, so the turn can still write its
 * cancelled reply. */
const RESTART_CANCEL_GRACE_MS = 500;
/** Lets the kill settle before the prewarm spawns a fresh child. */
const RESTART_PREWARM_DELAY_MS = 500;
/** The status bar's animation frames alternate on wall-clock seconds. */
const STATUS_BAR_REFRESH_MS = 1000;

class EpicHandshakeTier {
  private readonly disposables: vscode.Disposable[] = [];
  private dispatcher: CodexDispatcher | null = null;
  private readonly loggerHandle = createEpicHandshakeLogger();
  private readonly logger = this.loggerHandle.logger;
  private statusBar: ReturnType<typeof createEpicHandshakeStatusBarItem> | null = null;
  private refreshTimer: ReturnType<typeof setInterval> | null = null;
  private enableWatch: EnableSettingWatch | null = null;
  readonly bridgeStage: BridgeStageCoordinator;
  readonly lateReplyInbox: InboxCoordinator;

  constructor(
    private readonly context: vscode.ExtensionContext,
    private readonly events: EventHub
  ) {
    this.bridgeStage = new BridgeStageCoordinator(events);
    this.lateReplyInbox = new InboxCoordinator(events);
  }

  activate(): void {
    this.bridgeStage.start();
    this.lateReplyInbox.start();
    // Envelopes from the layout with no workspace folders move into
    // their workspace's folder, and runtime flags a crash left behind
    // are cleared so none of them pins the widget. Pending replies
    // survive activation.
    migrateLegacyEnvelopes(this.logger);
    clearStaleRuntimeFiles();
    sweepStaleClipboardStages(this.logger);
    this.disposables.push(wireBridgeToastProbes());
    this.disposables.push(registerHealthSection(appendEpicHandshakeHealth));
    this.statusBar = createEpicHandshakeStatusBarItem(
      this.context,
      this.events,
      this.bridgeStage,
      this.lateReplyInbox
    );
    this.disposables.push(
      ...registerEpicHandshakeCommands({
        logger: this.logger,
        refreshStatusBar: () => this.refreshStatusBar(),
        restartCodexBridge: () => this.restartBridge(),
        compactCodexSession: async () =>
          this.dispatcher === null
            ? { kind: "failed", message: "the bridge is not running" }
            : this.dispatcher.compactSession(),
      })
    );
    this.enableWatch = watchEnableSetting({
      logger: this.logger,
      startBridge: () => this.startBridge(),
      stopBridge: () => this.stopBridge(),
    });
    this.disposables.push(this.enableWatch);
    this.refreshStatusBar();
    this.disposables.push(
      this.events.on("bridge.phaseChanged", () => this.refreshStatusBar()),
      this.events.on("bridge.stageChanged", () => this.refreshStatusBar()),
      this.events.on("inbox.countChanged", () => this.refreshStatusBar())
    );
    if (isEpicHandshakeEnabled()) {
      if (!epicHandshakeProvidersPresent()) {
        void unflipForMissingProvider();
      } else {
        // Behind the provider check, so a bridge about to be turned off
        // is never registered for a moment first.
        refreshBridgeInstall();
        void this.startBridge();
      }
    } else {
      // A sibling window with the bridge on leaves a user-scope MCP
      // entry that outlives it. Removing it here keeps this window's
      // Claude sessions from being offered tools that are turned off.
      void vscode.commands.executeCommand("wat321.bridge.uninstallUnified");
    }
    seedDefaultWaitMode();
  }

  deactivate(): void {
    void this.stopBridge();
    this.statusBar?.dispose();
    this.statusBar = null;
    this.loggerHandle.dispose();
    this.bridgeStage.dispose();
    this.lateReplyInbox.dispose();
    for (const d of this.disposables) d.dispose();
    this.disposables.length = 0;
  }

  /** Stop a stuck bridge and leave it ready: cancel the running turn,
   * kill the app-server, clear this workspace's runtime flags, then
   * prewarm. The session, the wait mode, the sandbox choice, and late
   * replies are kept. */
  async restartBridge(): Promise<void> {
    const ws = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
    if (ws !== undefined) {
      writeCancelFlag(ws);
    }
    await new Promise((r) => setTimeout(r, RESTART_CANCEL_GRACE_MS));
    this.dispatcher?.forceRestart();
    if (ws !== undefined) {
      clearBridgeRuntimeFlags(ws);
    }
    this.logger.info("bridge restarted");
    const prewarmTimer = setTimeout(() => {
      void this.dispatcher?.prewarm();
    }, RESTART_PREWARM_DELAY_MS);
    prewarmTimer.unref?.();
  }

  /** Reset WAT321: stop the bridge, remove it from Claude, and wipe
   * this workspace's bridge state. Other windows' state and the shared
   * scripts are left alone. */
  async resetCleanup(): Promise<void> {
    await this.stopBridge();
    try {
      await vscode.commands.executeCommand("wat321.bridge.uninstallUnified");
    } catch {
      // best-effort: a reset goes through even when the removal fails
    }
    clearClipboardStaging();
    const ws = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
    if (ws) {
      wipeWorkspaceEpicHandshakeState(ws);
    }
    // The reset writes the setting off next, and that change has
    // nothing left to stop or unregister.
    this.enableWatch?.markStopped();
  }

  private refreshStatusBar(): void {
    if (this.statusBar === null) return;
    const ws = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath ?? null;
    this.statusBar.refresh({
      enabled: isEpicHandshakeEnabled(),
      workspacePath: ws,
    });
  }

  private async startBridge(): Promise<void> {
    const ws =
      vscode.workspace.workspaceFolders?.[0]?.uri.fsPath ?? process.cwd();
    this.logger.info(`startBridge workspace=${ws}`);
    // The clipboard helper is refreshed on every start. Claude runs it
    // from a fixed path under the WAT321 folder, so an upgrade would
    // otherwise leave the previous version in use. The MCP server's own
    // scripts are refreshed by its installer.
    try {
      extractStageClipboardScript(this.context);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.logger.warn(`stage-clipboard.mjs refresh on activate failed: ${msg}`);
    }
    // The widget ticks only while the bridge is on.
    if (this.refreshTimer === null) {
      this.refreshTimer = setInterval(
        () => this.refreshStatusBar(),
        STATUS_BAR_REFRESH_MS
      );
    }
    this.refreshStatusBar();
    if (this.dispatcher !== null) return;
    // No Codex process starts here. The app-server spawns on the first
    // prompt, which pays the cold start.
    this.dispatcher = new CodexDispatcher(ws, this.logger);
    this.dispatcher.start();
  }

  private async stopBridge(): Promise<void> {
    if (this.refreshTimer !== null) {
      clearInterval(this.refreshTimer);
      this.refreshTimer = null;
    }
    if (this.dispatcher !== null) {
      await this.dispatcher.stop();
      this.dispatcher = null;
    }
    this.refreshStatusBar();
  }
}

interface EpicHandshakeHandle extends vscode.Disposable {
  resetCleanup: () => Promise<void>;
  /** The tier's stage coordinator, which the session-token widgets
   * read to animate while a bridge turn runs. */
  bridgeStage: BridgeStageCoordinator;
  lateReplyInbox: InboxCoordinator;
}

export function activateEpicHandshake(
  context: vscode.ExtensionContext,
  events: EventHub
): EpicHandshakeHandle {
  const tier = new EpicHandshakeTier(context, events);
  tier.activate();
  return {
    dispose: () => tier.deactivate(),
    resetCleanup: () => tier.resetCleanup(),
    bridgeStage: tier.bridgeStage,
    lateReplyInbox: tier.lateReplyInbox,
  };
}
