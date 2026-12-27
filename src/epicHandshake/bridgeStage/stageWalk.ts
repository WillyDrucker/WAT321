import { BRIDGE_STAGE_ORDER, STAGE_LATCH_MS, type BridgeStage, type BridgeTarget, type BridgeWaitMode } from "../../engine/bridgeTypes";
import type { Heartbeat } from "../../engine/turnHeartbeat";

/**
 * Leads the status bar through the stages of a turn, one after the other and each for long enough to be
 * seen. Codex can report two of them between two looks, and be done before the second one was shown.
 */

/** A stage nothing more is heard from goes on after this long: a turn with many tools says `working` until
 * its last message. None goes on to `complete` by itself, so that one always means it. */
const LONGEST_MS: Partial<Record<BridgeStage, number>> = { dispatched: 30_000, received: 15_000, working: 30_000 };

/** Once a turn is over the stages it has left only flash. The first one keeps its time. */
const CATCH_UP_MS = 500;

/** A turn whose heartbeat goes before it was complete was cancelled or failed. */
const LOST_MS = 3_000;

export interface ShownTurn {
  dispatchId: string;
  target: BridgeTarget;
  waitMode?: BridgeWaitMode;
  turnStartedAt: number;
  stage: BridgeStage;
  shownAt: number;
  /** The furthest it has reported. The walk goes on to there, also after the heartbeat is gone. */
  reached: BridgeStage;
  lostAt: number | null;
}

export class StageWalk {
  private turn: ShownTurn | null = null;
  /** The last turn that was shown to its end. Its heartbeat stays a while and would start it all again. */
  private finishedId: string | null = null;

  /** The turn on show. Whoever looks for heartbeats keeps to it, though another one may be newer. */
  get dispatchId(): string | undefined {
    return this.turn?.dispatchId;
  }

  stop(): void {
    this.turn = null;
  }

  /** Takes the heartbeat as it is now, and returns the turn with the stage to show. */
  step(beat: Heartbeat | null, now: number): ShownTurn | null {
    if (this.turn !== null) this.goOn(this.turn, beat?.dispatchId === this.turn.dispatchId ? beat : null, now);
    if (this.turn === null && beat !== null && beat.dispatchId !== this.finishedId) this.turn = begin(beat, now);
    return this.turn;
  }

  private goOn(turn: ShownTurn, beat: Heartbeat | null, now: number): void {
    turn.lostAt = beat === null ? (turn.lostAt ?? now) : null;
    if (beat !== null && indexOf(beat.stage) > indexOf(turn.reached)) turn.reached = beat.stage;
    if (turn.lostAt !== null && now - turn.lostAt >= LOST_MS && turn.reached !== "complete") return this.stop();

    const shownMs = now - turn.shownAt;
    if (turn.stage === "complete") {
      if (shownMs < STAGE_LATCH_MS.complete) return;
      this.finishedId = turn.dispatchId;
      return this.stop();
    }
    const isAhead = indexOf(turn.reached) > indexOf(turn.stage);
    const isOver = turn.reached === "complete" && turn.stage !== "dispatched";
    const dueMs = isAhead ? (isOver ? CATCH_UP_MS : STAGE_LATCH_MS[turn.stage]) : (LONGEST_MS[turn.stage] ?? Infinity);
    if (shownMs < dueMs) return;
    turn.stage = BRIDGE_STAGE_ORDER[indexOf(turn.stage) + 1];
    turn.shownAt = now;
  }
}

/** Always at the first stage, also for a turn that's further by now. */
function begin({ dispatchId, target, waitMode, turnStartedAt = Date.now(), stage }: Heartbeat, now: number): ShownTurn {
  return { dispatchId, target, waitMode, turnStartedAt, stage: "dispatched", shownAt: now, reached: stage, lostAt: null };
}

function indexOf(stage: BridgeStage): number {
  return BRIDGE_STAGE_ORDER.indexOf(stage);
}
