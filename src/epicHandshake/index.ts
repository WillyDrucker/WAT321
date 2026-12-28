import { join } from "node:path";
import * as vscode from "vscode";
import { errorText } from "../engine/errorText";
import type { EventHub } from "../engine/eventHub";
import { removeFolder } from "../engine/fs/remove";
import { registerHealthSection } from "../engine/healthCommand";
import { LateReplyCounter } from "../engine/mailbox/lateReplyCounter";
import { openWorkspaceId, openWorkspacePath } from "../engine/openWorkspace";
import { EPIC_HANDSHAKE_DIR } from "../engine/wat321Paths";
import { pickWaitMode } from "../shared/bridge/bridgeFlags";
import { BridgeStageCoordinator } from "./bridgeStage/bridgeStageCoordinator";
import { wireBridgeToastProbes } from "./bridgeToastProbes";
import { removeImages } from "./clipboard/clipboardImage";
import { installStageClipboardScript } from "./clipboard/stageClipboardInstaller";
import { CodexDispatcher } from "./codexTurn/codexDispatcher";
import { clearBridgeRuntimeFlags, writeCancelFlag } from "./codexTurn/turnFlags";
import { START_WAIT_MODE } from "./codexTurn/waitMode";
import { registerEpicHandshakeCommands } from "./commandRegistration";
import { type EnableSettingWatch, refreshBridgeInstall, turnOffWithoutProvider, watchEnableSetting } from "./epicHandshakeEnableFlow";
import { appendEpicHandshakeHealth } from "./epicHandshakeHealth";
import { createEpicHandshakeLogger } from "./epicHandshakeLogger";
import { hasProvidersForBridge, isEpicHandshakeEnabled } from "./epicHandshakeSetting";
import { wipeWorkspaceEpicHandshakeState } from "./repair/resetWipe";
import { EpicHandshakeStatusBarItem } from "./statusBar/statusBarItem";

/** How long a restart leaves a cancelled turn to write its answer, and then Codex to end. */
const RESTART_STEP_MS = 500;
/** The icon blinks by the second. */
const REFRESH_MS = 1_000;

/**
 * Epic Handshake, the bridge from a Claude session to Codex. This side runs what Claude asks Codex. Claude
 * itself starts the server that hands the questions over, and `bridgeInstall` tells it to.
 */
class EpicHandshake implements vscode.Disposable {
  /** What the bridge is doing, for the session items as well. */
  readonly bridgeStage: BridgeStageCoordinator;
  private readonly lateReplies: LateReplyCounter;
  private readonly log = createEpicHandshakeLogger();
  private readonly statusBarItem: EpicHandshakeStatusBarItem;
  private readonly enableWatch: EnableSettingWatch;
  private readonly disposables: vscode.Disposable[];
  private dispatcher: CodexDispatcher | null = null;
  private refreshTimer: ReturnType<typeof setInterval> | null = null;

  constructor(
    private readonly context: vscode.ExtensionContext,
    events: EventHub
  ) {
    const { logger } = this.log;
    removeImages({ onlyOld: true });
    removeHandledPrompts();
    this.bridgeStage = new BridgeStageCoordinator(events);
    this.lateReplies = new LateReplyCounter(events);
    this.bridgeStage.start();
    this.lateReplies.start();
    const workspacePath = openWorkspacePath();
    if (workspacePath !== null) {
      clearBridgeRuntimeFlags(workspacePath);
      pickWaitMode(openWorkspaceId(), START_WAIT_MODE);
    }

    const refresh = (): void => this.refreshStatusBar();
    this.statusBarItem = new EpicHandshakeStatusBarItem(events, this.bridgeStage, this.lateReplies);
    this.enableWatch = watchEnableSetting({
      logger,
      startBridge: () => this.startBridge(),
      stopBridge: () => this.stopBridge(),
    });
    this.disposables = [
      this.bridgeStage,
      this.lateReplies,
      this.statusBarItem,
      this.enableWatch,
      wireBridgeToastProbes(),
      registerHealthSection(appendEpicHandshakeHealth),
      ...registerEpicHandshakeCommands({
        logger,
        refreshStatusBar: refresh,
        restartCodexBridge: () => this.restartBridge(),
        compactCodexSession: async () =>
          (await this.dispatcher?.compactSession()) ?? { kind: "failed", message: "the bridge is not running" },
      }),
      events.on("bridge.phaseChanged", refresh),
      events.on("bridge.stageChanged", refresh),
      events.on("inbox.countChanged", refresh),
      this.log,
    ];
    this.startIfEnabled();
  }

  dispose(): void {
    if (this.refreshTimer !== null) clearInterval(this.refreshTimer);
    void this.dispatcher?.stop();
    this.dispatcher = null;
    for (const disposable of this.disposables) disposable.dispose();
  }

  /** What Reset WAT321 does here: the bridge stops and leaves Claude, and this project's part of its state
   * goes. Other windows keep theirs. */
  async resetCleanup(): Promise<void> {
    await this.stopBridge();
    try {
      await vscode.commands.executeCommand("wat321.bridge.uninstallUnified");
    } catch {
      // The Bridge output says why, and the reset goes on.
    }
    removeImages();
    const workspacePath = openWorkspacePath();
    if (workspacePath) wipeWorkspaceEpicHandshakeState(workspacePath);
    // The reset turns the setting off next, and there's nothing left to stop then.
    this.enableWatch.markStopped();
  }

  private startIfEnabled(): void {
    if (!isEpicHandshakeEnabled()) {
      // A window that had it on can have left it with Claude, which would offer tools that are off.
      void vscode.commands.executeCommand("wat321.bridge.uninstallUnified");
    } else if (hasProvidersForBridge()) {
      refreshBridgeInstall();
      this.startBridge();
    } else {
      void turnOffWithoutProvider();
    }
  }

  private startBridge(): void {
    const { logger } = this.log;
    try {
      installStageClipboardScript(this.context);
    } catch (err) {
      logger.warn(`stage-clipboard.mjs isn't up to date: ${errorText(err)}`);
    }
    this.refreshTimer ??= setInterval(() => this.refreshStatusBar(), REFRESH_MS);
    this.refreshStatusBar();
    // Codex works in a folder, so without one there's nothing to run. It starts with the first prompt.
    const workspacePath = openWorkspacePath();
    if (workspacePath === null || this.dispatcher !== null) return;
    this.dispatcher = new CodexDispatcher(workspacePath, logger);
    this.dispatcher.start();
  }

  private async stopBridge(): Promise<void> {
    if (this.refreshTimer !== null) clearInterval(this.refreshTimer);
    this.refreshTimer = null;
    const { dispatcher } = this;
    this.dispatcher = null;
    await dispatcher?.stop();
    this.refreshStatusBar();
  }

  /** Gets a stuck bridge going again: the turn is cancelled, Codex ended and started anew. The session, the
   * picks and late replies stay. */
  private async restartBridge(): Promise<void> {
    const workspacePath = openWorkspacePath();
    if (workspacePath !== null) writeCancelFlag(workspacePath);
    await new Promise((done) => setTimeout(done, RESTART_STEP_MS));
    this.dispatcher?.forceRestart();
    if (workspacePath !== null) clearBridgeRuntimeFlags(workspacePath);
    this.log.logger.info("bridge restarted");
    setTimeout(() => void this.dispatcher?.prewarm(), RESTART_STEP_MS);
  }

  private refreshStatusBar(): void {
    this.statusBarItem.refresh(isEpicHandshakeEnabled());
  }
}

/** Older versions kept the prompts they had answered. */
function removeHandledPrompts(): void {
  removeFolder(join(EPIC_HANDSHAKE_DIR, "sent", "codex"));
}

export function activateEpicHandshake(context: vscode.ExtensionContext, events: EventHub): EpicHandshake {
  return new EpicHandshake(context, events);
}
