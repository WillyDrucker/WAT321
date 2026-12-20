import { existsSync, watch, type FSWatcher } from "node:fs";
import type * as vscode from "vscode";
import type {
  BridgeStageReader,
  BridgeStageSnapshot,
  BridgeWaitMode,
} from "../../engine/bridgeTypes";
import type { EventHub } from "../../engine/eventHub";
import { readNewestHeartbeat } from "../../engine/heartbeat/heartbeatReader";
import { sweepDeadHeartbeats } from "../../engine/heartbeat/heartbeatWriter";
import { EPIC_HANDSHAKE_DIR } from "../../engine/wat321Paths";
import { workspaceHash } from "../../engine/workspaceHash";
import { currentWorkspacePath, isBridgeBusy, isPaused } from "../bridgeWindowState";
import { readSessionPin } from "../codexSettings/codexSessionSettings";
import { currentWaitMode } from "../codexTurn/waitMode";
import { readWaitStatus } from "../codexTurn/waitStatus";
import { returningFlagPath } from "../epicHandshakePaths";
import {
  IDLE_SNAPSHOT,
  IDLE_SUSPEND_MS,
  LATCH_ORPHAN_GRACE_MS,
  TICK_INTERVAL_MS,
  WATCH_DEBOUNCE_MS,
  type LatchState,
} from "./bridgeStageMap";
import {
  idleSnapshot,
  latchedSnapshot,
  preCeremonySnapshot,
  synthesizeHeartbeat,
  type SnapshotContext,
} from "./bridgeStageSnapshots";
import { advanceLatch } from "./bridgeStageWalker";

/**
 * The one source of bridge state for the status bar. The bridge widget
 * and both session-token widgets read `snapshot()`, so all three show
 * the same stage at the same moment. This class owns the poll, the file
 * watch, and the latch. The walk itself is `advanceLatch`.
 */
export class BridgeStageCoordinator
  implements vscode.Disposable, BridgeStageReader
{
  private latchState: LatchState | null = null;
  private lastSnapshot: BridgeStageSnapshot = IDLE_SNAPSHOT;
  private interval: ReturnType<typeof setInterval> | null = null;
  private watcher: FSWatcher | null = null;
  private debounceTimer: ReturnType<typeof setTimeout> | null = null;
  private lastNonIdleAt = Date.now();
  /** The envelope the walk last let go of. Its heartbeat stays readable
   * until its cleanup, and without this the next tick would walk the
   * finished turn again. Cleared when another envelope appears. */
  private lastCompletedEnvelopeId: string | null = null;

  constructor(private readonly events: EventHub) {}

  /** Begin monitoring. A second call changes nothing. */
  start(): void {
    if (this.interval !== null) return;
    sweepDeadHeartbeats();
    this.tick();
    this.resumeTimer();
  }

  private resumeTimer(): void {
    if (this.interval !== null) return;
    this.interval = setInterval(() => this.tick(), TICK_INTERVAL_MS);
  }

  private suspendTimer(): void {
    if (this.interval === null) return;
    clearInterval(this.interval);
    this.interval = null;
  }

  /** Watch the Epic Handshake folder, where every flag and heartbeat
   * lands. Tried again on each tick until the folder exists. A failed
   * watch costs only speed, since the poll keeps running without one. */
  private attachWatcher(): void {
    if (this.watcher !== null) return;
    if (!existsSync(EPIC_HANDSHAKE_DIR)) return;
    try {
      this.watcher = watch(EPIC_HANDSHAKE_DIR, { persistent: false }, () => {
        if (this.debounceTimer !== null) clearTimeout(this.debounceTimer);
        this.debounceTimer = setTimeout(() => {
          this.debounceTimer = null;
          this.resumeTimer();
          this.tick();
        }, WATCH_DEBOUNCE_MS);
      });
      this.watcher.on("error", () => {
        this.detachWatcher();
        this.resumeTimer();
      });
    } catch {
      this.watcher = null;
    }
  }

  private detachWatcher(): void {
    if (this.debounceTimer !== null) {
      clearTimeout(this.debounceTimer);
      this.debounceTimer = null;
    }
    if (this.watcher !== null) {
      try {
        this.watcher.close();
      } catch {
        // best-effort
      }
      this.watcher = null;
    }
  }

  /** Recompute the snapshot and emit `bridge.phaseChanged` and
   * `bridge.stageChanged` on a transition. */
  private tick(): void {
    this.attachWatcher();
    const next = this.compute();
    const prev = this.lastSnapshot;
    this.lastSnapshot = next;
    if (prev.phase !== next.phase) {
      this.events.emit("bridge.phaseChanged", {
        from: prev.phase,
        to: next.phase,
        workspacePath: next.workspacePath,
      });
    }
    if (prev.latchedStage !== next.latchedStage) {
      this.events.emit("bridge.stageChanged", {
        from: prev.latchedStage,
        to: next.latchedStage,
        workspacePath: next.workspacePath,
      });
    }
    const now = Date.now();
    if (next.phase !== "idle") {
      this.lastNonIdleAt = now;
    } else if (
      // Only the watch can wake a stopped poll, so the poll stops only
      // while a watch is in place.
      this.watcher !== null &&
      now - this.lastNonIdleAt >= IDLE_SUSPEND_MS
    ) {
      this.suspendTimer();
    }
  }

  snapshot(): BridgeStageSnapshot {
    return this.lastSnapshot;
  }

  /** Call `handler` on every phase or stage transition. Returns a
   * disposer. */
  onChange(handler: () => void): { dispose(): void } {
    const subs = [
      this.events.on("bridge.phaseChanged", () => handler()),
      this.events.on("bridge.stageChanged", () => handler()),
    ];
    return {
      dispose: () => {
        for (const s of subs) s.dispose();
      },
    };
  }

  dispose(): void {
    this.suspendTimer();
    this.detachWatcher();
    this.latchState = null;
    this.lastSnapshot = IDLE_SNAPSHOT;
  }

  private compute(): BridgeStageSnapshot {
    const workspacePath = currentWorkspacePath();
    if (workspacePath === null) {
      this.latchState = null;
      return { ...IDLE_SNAPSHOT, workspacePath: null };
    }

    if (isPaused()) {
      this.latchState = null;
      return { ...IDLE_SNAPSHOT, workspacePath, paused: true };
    }

    const wsHash = workspaceHash(workspacePath);
    // The walk follows one turn. Asking for its envelope keeps the
    // reader on it when a parallel dispatch writes a fresher heartbeat.
    const rawHeartbeat = readNewestHeartbeat(
      wsHash,
      this.latchState?.envelopeId
    );
    const waitMode: BridgeWaitMode =
      this.latchState?.waitMode ??
      rawHeartbeat?.waitMode ??
      currentWaitMode(workspacePath);
    const ctx: SnapshotContext = {
      workspacePath,
      returning: existsSync(returningFlagPath(wsHash)),
      waitMode,
      codexEffort: readSessionPin(workspacePath).effort,
      waitInfo: readWaitStatus(wsHash),
    };
    const now = Date.now();

    if (this.latchState !== null) {
      const matchedHb =
        rawHeartbeat !== null &&
        rawHeartbeat.dispatchId === this.latchState.envelopeId
          ? rawHeartbeat
          : null;
      if (matchedHb !== null) {
        this.latchState = { ...this.latchState, lostHeartbeatAt: null };
      } else if (this.latchState.lostHeartbeatAt === null) {
        this.latchState = { ...this.latchState, lostHeartbeatAt: now };
      }

      const orphaned =
        this.latchState.lostHeartbeatAt !== null &&
        this.latchState.lastTargetStage !== "complete" &&
        now - this.latchState.lostHeartbeatAt >= LATCH_ORPHAN_GRACE_MS;
      if (orphaned) {
        this.latchState = null;
      } else {
        const hbForWalker =
          matchedHb ?? synthesizeHeartbeat(this.latchState, wsHash, now);
        const result = advanceLatch(this.latchState, hbForWalker, now);
        this.latchState = result.nextLatch;
        if (result.releasedEnvelopeId !== null) {
          this.lastCompletedEnvelopeId = result.releasedEnvelopeId;
        }
        if (result.displayedStage !== null && this.latchState !== null) {
          return latchedSnapshot(ctx, this.latchState, result.displayedStage, hbForWalker, now);
        }
      }
    }

    // No walk is running. Any heartbeat but the finished turn's starts
    // one, which also picks a turn back up after a window reload.
    if (
      rawHeartbeat !== null &&
      rawHeartbeat.dispatchId !== this.lastCompletedEnvelopeId
    ) {
      const result = advanceLatch(null, rawHeartbeat, now);
      this.latchState = result.nextLatch;
      this.lastCompletedEnvelopeId = null;
      if (result.displayedStage !== null && this.latchState !== null) {
        return latchedSnapshot(ctx, this.latchState, result.displayedStage, rawHeartbeat, now);
      }
    }

    if (isBridgeBusy(workspacePath)) return preCeremonySnapshot(ctx);
    return idleSnapshot(ctx, rawHeartbeat);
  }
}
