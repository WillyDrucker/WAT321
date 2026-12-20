import {
  BRIDGE_STAGE_ORDER,
  STAGE_LATCH_MS,
  type BridgeStage,
} from "../../engine/bridgeTypes";
import type { Heartbeat } from "../../engine/heartbeat/heartbeatTypes";
import {
  COMPLETE_WALK_HOLD_MS,
  FAST_WALK_INTERMEDIATE_MS,
  STAGE_MAX_HOLD_MS,
  stageIdx,
  type LatchState,
} from "./bridgeStageMap";

/**
 * The stage walk as a pure step: the previous latch and a heartbeat in,
 * the next latch and the stage to show out. No I/O, and its inputs are
 * never changed. A new envelope starts at stage 1, a turn that is level
 * with its display holds, and one that is ahead advances a single stage
 * once the shown stage has had its floor.
 */

interface AdvanceLatchResult {
  /** Null once the walk has let go of the turn. */
  nextLatch: LatchState | null;
  /** Null once the walk has let go of the turn. */
  displayedStage: BridgeStage | null;
  /** The envelope the walk let go of this tick, else null. Its
   * heartbeat can stay readable a little longer, and the coordinator
   * uses this to keep from walking it a second time. */
  releasedEnvelopeId: string | null;
}

/** Advance the walk one tick. */
export function advanceLatch(
  prevLatch: LatchState | null,
  hb: Heartbeat,
  now: number
): AdvanceLatchResult {
  if (prevLatch === null || prevLatch.envelopeId !== hb.dispatchId) {
    return startNewEnvelope(hb, now);
  }

  // The remembered target only moves forward, so the walk keeps heading
  // for `complete` after the heartbeat file is gone.
  const targetIdx = stageIdx(hb.stage);
  const refreshedTarget: BridgeStage =
    targetIdx > stageIdx(prevLatch.lastTargetStage)
      ? hb.stage
      : prevLatch.lastTargetStage;

  const displayedIdx = stageIdx(prevLatch.displayedStage);
  const heldMs = now - prevLatch.displayedAt;
  const maxMs = STAGE_MAX_HOLD_MS[prevLatch.displayedStage];

  // A stage held past its ceiling steps on with no signal to follow,
  // though never into `complete`, which only the turn can report.
  const shouldForceAdvance =
    targetIdx <= displayedIdx &&
    maxMs > 0 &&
    heldMs >= maxMs &&
    displayedIdx + 1 < BRIDGE_STAGE_ORDER.length - 1;

  if (targetIdx <= displayedIdx && !shouldForceAdvance) {
    return holdStage(prevLatch, refreshedTarget, now);
  }
  return advanceStage(prevLatch, refreshedTarget, displayedIdx, heldMs, now);
}

/** A new envelope always opens on `dispatched`, even when its first
 * heartbeat already reports a later stage, so stage 1 is seen. */
function startNewEnvelope(hb: Heartbeat, now: number): AdvanceLatchResult {
  return {
    nextLatch: {
      envelopeId: hb.dispatchId,
      displayedStage: "dispatched",
      displayedAt: now,
      turnStartedAt: hb.turnStartedAt ?? now,
      completeWalkAt: null,
      lastTargetStage: hb.stage,
      lostHeartbeatAt: null,
      waitMode: hb.waitMode,
      target: hb.target,
    },
    displayedStage: "dispatched",
    releasedEnvelopeId: null,
  };
}

/** Stay on the shown stage. On stage 5 this runs the final hold and
 * lets go of the turn when it ends. */
function holdStage(
  prevLatch: LatchState,
  refreshedTarget: BridgeStage,
  now: number
): AdvanceLatchResult {
  let completeWalkAt = prevLatch.completeWalkAt;
  if (prevLatch.displayedStage === "complete" && completeWalkAt === null) {
    completeWalkAt = now;
  }
  if (completeWalkAt !== null && now - completeWalkAt >= COMPLETE_WALK_HOLD_MS) {
    return {
      nextLatch: null,
      displayedStage: null,
      releasedEnvelopeId: prevLatch.envelopeId,
    };
  }
  return {
    nextLatch: {
      ...prevLatch,
      completeWalkAt,
      lastTargetStage: refreshedTarget,
    },
    displayedStage: prevLatch.displayedStage,
    releasedEnvelopeId: null,
  };
}

/** Step to the next stage once the shown one has had its floor, which
 * is the short catch-up floor when the turn has already completed. */
function advanceStage(
  prevLatch: LatchState,
  refreshedTarget: BridgeStage,
  displayedIdx: number,
  heldMs: number,
  now: number
): AdvanceLatchResult {
  const catchingUp =
    refreshedTarget === "complete" && prevLatch.displayedStage !== "dispatched";
  const floorMs = catchingUp
    ? FAST_WALK_INTERMEDIATE_MS
    : STAGE_LATCH_MS[prevLatch.displayedStage];
  if (heldMs < floorMs) {
    return {
      nextLatch: { ...prevLatch, lastTargetStage: refreshedTarget },
      displayedStage: prevLatch.displayedStage,
      releasedEnvelopeId: null,
    };
  }
  const nextStage = BRIDGE_STAGE_ORDER[displayedIdx + 1];
  return {
    nextLatch: {
      ...prevLatch,
      displayedStage: nextStage,
      displayedAt: now,
      completeWalkAt: null,
      lastTargetStage: refreshedTarget,
    },
    displayedStage: nextStage,
    releasedEnvelopeId: null,
  };
}
