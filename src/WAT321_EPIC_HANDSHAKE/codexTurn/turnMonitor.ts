import { BRIDGE_STAGE_ORDER, type BridgeStage } from "../../engine/bridgeTypes";
import type { StageInfo } from "../../shared/codexRollout/turnStageTypes";
import type { RpcProgressKind, TurnMonitorOptions } from "./turnMonitorOptions";
import { stallWindowFor } from "./turnMonitorStallWindow";
import { TurnMonitorTimers } from "./turnMonitorTimers";

/**
 * Watchdog for one Codex turn. Progress reaches it two ways: RPC
 * notifications through `observeRpcProgress`, and a rollout poll that
 * catches the token and reasoning events the RPC stream never carries.
 * It only reports, through `onStall` and `onHardCap`. The caller sends
 * the interrupt, settles the turn, and calls `stop()`.
 *
 * Three budgets apply unless the turn is untimed: Codex acknowledges
 * the turn inside the activation window, each silence stays inside the
 * stall window for the running tool (pushed out by an announced sleep),
 * and the whole turn ends before the hard cap.
 */

/** How long Codex has to acknowledge a dispatched turn. */
const ACTIVATION_WINDOW_MS = 20_000;
const DEFAULT_HARD_CAP_MS = 300_000;
/** Cadence of the rollout poll. An unchanged file costs one stat. */
const ROLLOUT_POLL_MS = 5_000;

export class TurnMonitor {
  private readonly timers = new TurnMonitorTimers();
  private readonly hardCapMs: number;
  private readonly stallFloorMs: number;
  private readonly untimed: boolean;
  private started = false;
  private stopped = false;
  private lastProgressAt = 0;
  /** The rollout read last acted on, 0 before the first. */
  private seenRolloutVersion = 0;
  private currentStage: BridgeStage = "dispatched";
  private lastInfo: StageInfo | null = null;
  private turnStartAt = 0;
  /** When the sleep Codex announced ends, 0 while it is awake. */
  private asleepUntil = 0;

  constructor(private readonly options: TurnMonitorOptions) {
    this.hardCapMs = options.hardCapMs ?? DEFAULT_HARD_CAP_MS;
    this.stallFloorMs = options.stallFloorMs ?? 0;
    this.untimed = options.untimed ?? false;
  }

  /** Begin watching: the hard cap, the activation window, the rollout
   * poll, and the stall timer. */
  start(): void {
    if (this.started) return;
    this.started = true;
    this.turnStartAt = Date.now();
    this.lastProgressAt = this.turnStartAt;

    if (!this.untimed) {
      this.timers.armHardCap(this.hardCapMs, () => {
        if (this.stopped) return;
        this.options.logger.warn(
          `[monitor] hard cap ${this.hardCapMs}ms exceeded - forcing interrupt`
        );
        this.options.onHardCap();
      });
      this.timers.armActivation(ACTIVATION_WINDOW_MS, () => {
        if (this.stopped || this.currentStage !== "dispatched") return;
        this.options.logger.warn(
          `[monitor] activation window ${ACTIVATION_WINDOW_MS}ms passed with no task_started`
        );
        this.options.onStall("Codex never activated");
      });
    }

    // The poll runs even untimed and before the rollout exists: it is
    // the only source for the working, writing, and complete stages.
    this.timers.startPolling(ROLLOUT_POLL_MS, () => this.pollRollout());
    this.armStallTimer();
  }

  /** Any RPC progress resets the stall clock. `turn-started` also moves
   * the stage to `received` ahead of the rollout poll. */
  observeRpcProgress(kind: RpcProgressKind): void {
    if (this.stopped) return;
    this.lastProgressAt = Date.now();
    if (kind === "turn-started" && this.currentStage === "dispatched") {
      this.advanceStageTo("received", this.lastInfo);
    }
    // The sleep finishing ends its allowance, whatever it announced.
    if (kind === "sleep-completed") this.asleepUntil = 0;
    this.armStallTimer();
    // Reported even with no stage change, so the caller's heartbeat
    // stays fresh through a long stream of deltas.
    this.options.onProgress(this.currentStage, this.lastInfo ?? this.emptyInfo());
  }

  /** Codex announced a sleep of this length, null when the item is not
   * one. The stall clock then counts from the wake time, since nothing
   * reaches the stream or the rollout while Codex sleeps. Only the
   * sleep's own completion ends it early: a rollout write can lag the
   * announcement, and another item finishing is not a wake. */
  observeSleep(durationMs: number | null): void {
    if (this.stopped || durationMs === null) return;
    this.asleepUntil = Date.now() + durationMs;
    this.armStallTimer();
  }

  /** Move the stage forward on the caller's word, as when
   * `turn/completed` arrives. Never moves it back. */
  forceStage(stage: BridgeStage): void {
    if (this.stopped) return;
    this.advanceStageTo(stage, this.lastInfo);
  }

  /** Idempotent. Clears every timer. */
  stop(): void {
    if (this.stopped) return;
    this.stopped = true;
    this.timers.clearAll();
  }

  /** Read the turn's stage from its rollout, and count a write as
   * progress. The view is empty until Codex has written this turn's
   * `task_started`, so an earlier turn's stage never shows as this
   * one's. */
  private pollRollout(): void {
    if (this.stopped) return;
    const read = this.options.rollout.stage();
    if (read === null || read.version === this.seenRolloutVersion) return;
    this.seenRolloutVersion = read.version;
    this.lastInfo = read.info;

    if (read.info.stage !== this.currentStage) {
      this.advanceStageTo(read.info.stage, read.info);
    }
    this.lastProgressAt = Date.now();
    this.armStallTimer();
    // A write that moved no stage still shows Codex is alive.
    this.options.onProgress(this.currentStage, read.info);
  }

  /** Monotonic stage advance, one step at a time, so a jump still
   * reports every stage in between. A fast turn completes over RPC
   * before the poll has seen the writing stage, and the status bar
   * shows only the stages that were reported. */
  private advanceStageTo(target: BridgeStage, info: StageInfo | null): void {
    const currentIdx = BRIDGE_STAGE_ORDER.indexOf(this.currentStage);
    const targetIdx = BRIDGE_STAGE_ORDER.indexOf(target);
    if (targetIdx <= currentIdx) return;

    const effectiveInfo = info ?? this.emptyInfo();
    const tool = info?.activeTool ? ` tool=${info.activeTool.name}` : "";

    for (let i = currentIdx + 1; i <= targetIdx; i++) {
      const step = BRIDGE_STAGE_ORDER[i];
      this.currentStage = step;
      const elapsedMs = Date.now() - this.turnStartAt;
      this.options.logger.info(
        `[monitor] stage=${step} elapsed=${elapsedMs}ms${tool}`
      );
      this.options.onProgress(step, effectiveInfo);
    }
  }

  /** Re-arm the stall timer from now. Every progress signal calls it,
   * which is what pushes the cut forward. */
  private armStallTimer(): void {
    if (this.stopped) return;
    this.timers.clearStall();
    // The activation window covers a turn Codex has not acknowledged.
    if (this.untimed || this.currentStage === "dispatched") return;
    const window =
      stallWindowFor(this.lastInfo, this.stallFloorMs) +
      Math.max(0, this.asleepUntil - Date.now());
    this.timers.armStall(window, () => {
      if (this.stopped) return;
      const sinceProgress = Date.now() - this.lastProgressAt;
      const toolLabel = this.lastInfo?.activeTool?.name
        ? ` during ${this.lastInfo.activeTool.name}`
        : "";
      const reason = `Codex stalled${toolLabel} (${Math.round(sinceProgress / 1000)}s since last signal)`;
      this.options.logger.warn(`[monitor] ${reason}`);
      this.options.onStall(reason);
    });
  }

  private emptyInfo(): StageInfo {
    return {
      stage: this.currentStage,
      plan: null,
      activeTool: null,
      toolCallCount: 0,
      reasoningTokens: 0,
      outputTokens: 0,
      cachedInputTokens: 0,
      inputTokens: 0,
      elapsedMs: Date.now() - this.turnStartAt,
    };
  }
}
