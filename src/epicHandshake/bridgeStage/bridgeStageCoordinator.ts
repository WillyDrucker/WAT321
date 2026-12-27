import { existsSync } from "node:fs";
import type * as vscode from "vscode";
import { STAGE_LATCH_MS, type BridgeStageReader, type BridgeStageSnapshot } from "../../engine/bridgeTypes";
import type { EventHub } from "../../engine/eventHub";
import { FolderWatchSet } from "../../engine/mailbox/folderWatchSet";
import { runningWait } from "../../engine/mailbox/replyWait";
import { returningFlagPath } from "../../engine/mailbox/returningFlag";
import { openWorkspaceId, openWorkspacePath } from "../../engine/openWorkspace";
import { readNewestHeartbeat, sweepDeadHeartbeats } from "../../engine/turnHeartbeat";
import { EPIC_HANDSHAKE_DIR } from "../../engine/wat321Paths";
import { isBridgePaused, pickedWaitMode } from "../../shared/bridge/bridgeFlags";
import { isBridgeBusy } from "../bridgeWindowState";
import { readSessionPin } from "../codexSettings/codexSessionPin";
import { StageWalk } from "./stageWalk";

/**
 * What the bridge is doing, for the whole status bar. The bridge's item and both session items ask here, so
 * all three show the same moment. It looks at the files again whenever one of them changes, and in between
 * for what only time moves.
 */

const LOOK_MS = 1_000;
/** With nothing going on, a change in the folder is what tells of a new turn. This is for one that got lost. */
const IDLE_LOOK_MS = 5_000;
/** A file comes and goes in several steps. */
const WATCH_DEBOUNCE_MS = 50;
/** For so long a turn is only just beginning, which is as long as its first stage shows. */
const CEREMONY_MS = STAGE_LATCH_MS.dispatched;

const NOTHING: BridgeStageSnapshot = {
  workspacePath: null,
  phase: "idle",
  latchedStage: null,
  returning: false,
  paused: false,
  heartbeat: null,
  waitMode: "adaptive",
  codexEffort: null,
  waitInfo: null,
};

export class BridgeStageCoordinator implements vscode.Disposable, BridgeStageReader {
  private readonly walk = new StageWalk();
  private readonly watcher = new FolderWatchSet(() => this.look(), WATCH_DEBOUNCE_MS, /\.(flag|json)$/);
  private timer: ReturnType<typeof setTimeout> | null = null;
  private shown = NOTHING;

  constructor(private readonly events: EventHub) {}

  start(): void {
    if (this.timer !== null) return;
    sweepDeadHeartbeats();
    this.look();
  }

  snapshot(): BridgeStageSnapshot {
    return this.shown;
  }

  onChange(handler: () => void): vscode.Disposable {
    const phase = this.events.on("bridge.phaseChanged", handler);
    const stage = this.events.on("bridge.stageChanged", handler);
    return {
      dispose: () => {
        phase.dispose();
        stage.dispose();
      },
    };
  }

  dispose(): void {
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = null;
    this.watcher.close();
    this.walk.stop();
    this.shown = NOTHING;
  }

  private look(): void {
    if (this.timer !== null) clearTimeout(this.timer);
    this.watcher.sync([EPIC_HANDSHAKE_DIR]);
    const before = this.shown;
    this.shown = this.read(Date.now());
    const { workspacePath, phase, latchedStage } = this.shown;
    this.timer = setTimeout(() => this.look(), phase === "idle" ? IDLE_LOOK_MS : LOOK_MS);
    if (phase !== before.phase) this.events.emit("bridge.phaseChanged", { from: before.phase, to: phase, workspacePath });
    if (latchedStage !== before.latchedStage) {
      this.events.emit("bridge.stageChanged", { from: before.latchedStage, to: latchedStage, workspacePath });
    }
  }

  private read(now: number): BridgeStageSnapshot {
    const workspacePath = openWorkspacePath();
    const id = openWorkspaceId();
    const paused = workspacePath !== null && isBridgePaused(id);
    if (workspacePath === null || paused) {
      this.walk.stop();
      return { ...NOTHING, workspacePath, paused };
    }
    const beat = readNewestHeartbeat(id, this.walk.dispatchId);
    const turn = this.walk.step(beat, now);
    const phase =
      turn === null ? (isBridgeBusy(workspacePath) ? "pre-ceremony" : "idle") : now - turn.turnStartedAt < CEREMONY_MS ? "ceremony" : "stage";
    return {
      workspacePath,
      phase,
      latchedStage: turn?.stage ?? null,
      returning: existsSync(returningFlagPath(id)),
      paused,
      heartbeat: phase === "pre-ceremony" ? null : (turn ?? beat),
      waitMode: turn?.waitMode ?? beat?.waitMode ?? pickedWaitMode(id),
      codexEffort: readSessionPin(workspacePath).effort,
      waitInfo: runningWait(id),
    };
  }
}
