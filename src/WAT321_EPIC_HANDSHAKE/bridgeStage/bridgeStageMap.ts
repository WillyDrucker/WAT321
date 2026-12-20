import {
  BRIDGE_STAGE_ORDER,
  STAGE_LATCH_MS,
  type BridgeStage,
  type BridgeStageSnapshot,
  type BridgeTarget,
  type BridgeWaitMode,
} from "../../engine/bridgeTypes";

/**
 * Timing for the Epic Handshake stage walk, and the latch the walk is
 * kept in. The walk shows the five `BridgeStage` values one at a time
 * and never skips one, each for at least its engine `STAGE_LATCH_MS`
 * floor. Stages 1 to 3 force-advance at `STAGE_MAX_HOLD_MS`. Stages 4
 * and 5 never do, so stage 5 always means the turn really finished.
 */

/** The most time a stage shows before the walk steps on with no signal
 * to follow, 0 for never. A tool-heavy turn reports `working` until its
 * last message, and a cold start reports nothing at all for a while.
 * `writing` is never left unprompted, or the walk would claim a turn
 * finished before Codex did. */
export const STAGE_MAX_HOLD_MS: Record<BridgeStage, number> = {
  dispatched: 30_000,
  received: 15_000,
  working: 30_000,
  writing: 0,
  complete: 0,
};

/** How long the opening ceremony runs from the turn's start. It is
 * stage 1's floor, so the session-token widgets end their ceremony as
 * the walk leaves stage 1. */
export const CEREMONY_MS = STAGE_LATCH_MS.dispatched;

/** The coordinator's poll. A file watch delivers most changes at once,
 * and the poll carries what only time moves: the ceremony ending and a
 * stage's hold running out. */
export const TICK_INTERVAL_MS = 1000;

/** How long the coordinator stays idle before its poll stops. The file
 * watch starts it again on the next change. */
export const IDLE_SUSPEND_MS = 30_000;

/** One atomic write raises several watch events. They are taken as one. */
export const WATCH_DEBOUNCE_MS = 50;

/** How long stage 5 holds before the walk lets go of the turn. */
export const COMPLETE_WALK_HOLD_MS = 3000;

/** How long a walk outlives its heartbeat when the turn never reported
 * `complete`, as after a cancel or a failure. A walk that did see
 * `complete` finishes regardless. */
export const LATCH_ORPHAN_GRACE_MS = 3000;

/** The floor for stages 2 to 4 once the turn has completed and the walk
 * is only catching up, so a fast turn flashes them and does not skip
 * them. Stages 1 and 5 keep their full holds. */
export const FAST_WALK_INTERMEDIATE_MS = 500;

export function stageIdx(s: BridgeStage): number {
  return BRIDGE_STAGE_ORDER.indexOf(s);
}

/** The walk for one turn. */
export interface LatchState {
  envelopeId: string;
  displayedStage: BridgeStage;
  displayedAt: number;
  /** When the turn began, from its heartbeat, or the moment the walk
   * started when the heartbeat carries none. Times the ceremony. */
  turnStartedAt: number;
  /** When stage 5 was first shown, which starts its hold. */
  completeWalkAt: number | null;
  /** The highest stage the turn's heartbeat has reported. The walk
   * keeps heading for it after the heartbeat file is gone, which
   * happens at turn end while the walk is often still behind. */
  lastTargetStage: BridgeStage;
  /** When the heartbeat first went missing, null while it is readable.
   * Times the orphan grace. */
  lostHeartbeatAt: number | null;
  /** The turn's own wait mode, from its first heartbeat. A per-call
   * argument can differ from the sticky flag. */
  waitMode?: BridgeWaitMode;
  /** The backend running the turn, from its first heartbeat, kept so a
   * reader still knows it after the heartbeat is gone. */
  target: BridgeTarget;
}

export const IDLE_SNAPSHOT: BridgeStageSnapshot = {
  workspacePath: null,
  phase: "idle",
  latchedStage: null,
  msInStage: 0,
  ceremonyActive: false,
  returning: false,
  paused: false,
  heartbeat: null,
  waitMode: "adaptive",
  codexEffort: null,
  waitInfo: null,
};
