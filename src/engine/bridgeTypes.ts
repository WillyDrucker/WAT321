/**
 * The Epic Handshake bridge's state vocabulary: turn stage, phase, wait
 * mode, and the snapshot the stage coordinator publishes. It lives in
 * the engine so the event hub and the shared widgets can name these
 * types without importing the tool tier that implements them.
 */

export type BridgePhase =
  | "idle"
  | "pre-ceremony"
  | "ceremony"
  | "stage";

/** The stage of a bridge turn. A turn only moves forward through them.
 * The status bar's walk and the heartbeat files key on it. */
export type BridgeStage =
  /** The prompt is on its way and the backend has not acknowledged it. */
  | "dispatched"
  /** The backend started the turn and is reading or reasoning. */
  | "received"
  /** A tool call was seen. */
  | "working"
  /** The final answer began, or reasoning resumed after the last tool
   * returned. */
  | "writing"
  /** The turn completed. */
  | "complete";

/** The five stages in walk order. Every stage comparison, walker
 * step, and heartbeat validation indexes into this one list. */
export const BRIDGE_STAGE_ORDER: readonly BridgeStage[] = [
  "dispatched",
  "received",
  "working",
  "writing",
  "complete",
];

/** How long the per-workspace returning flag stands before its writer
 * clears it. The walker's stage-5 latch holds for the same beat, so
 * the return arrow reads alike whether or not the walker drove the
 * dispatch. The MCP runtime mirrors it in `turnHeartbeat.mjs`. */
export const RETURNING_FLAG_MS = 3_000;

/** The least time each stage shows before the status bar's walk may
 * leave it. Codex can report two stages inside one poll, and without a
 * floor the first of them would never be seen. Stage 1 holds longest,
 * so the opening blink reads twice. */
export const STAGE_LATCH_MS: Record<BridgeStage, number> = {
  dispatched: 4000,
  received: 3000,
  working: 3000,
  writing: 3000,
  complete: RETURNING_FLAG_MS,
};

/** How long a finished turn's heartbeat stays on disk: every stage's
 * floor added up, so a walk still behind can read `complete` and play
 * the stages it has left. The MCP runtime mirrors it in
 * `turnHeartbeat.mjs`. */
export const HEARTBEAT_LINGER_MS = Object.values(STAGE_LATCH_MS).reduce(
  (sum, ms) => sum + ms,
  0
);

/** Guard for stage values read back from disk (heartbeat files,
 * rollout tails). An unknown value from a newer or hand-edited
 * writer must not reach `indexOf` and poison downstream lookups. */
export function isBridgeStage(value: unknown): value is BridgeStage {
  return (
    typeof value === "string" &&
    (BRIDGE_STAGE_ORDER as readonly string[]).includes(value)
  );
}

/** The backend a bridge dispatch is routed to. Names the mailbox an
 * envelope lands in, the dispatcher that serves it, and the writer of
 * its heartbeat. */
export type BridgeTarget = "codex" | "opencode" | "local";

/** The part of a turn's heartbeat the snapshot carries. The full shape
 * is `Heartbeat` in `engine/heartbeat/heartbeatTypes.ts`. */
interface BridgeHeartbeatInfo {
  /** Times the ceremony. */
  turnStartedAt?: number;
  /** Lets a session-token widget animate only for its own backend. */
  target: BridgeTarget;
}

/** The wait mode at snapshot time: whether Claude's call is blocked on
 * the bridge reply (`adaptive`, `standard`) or has already returned
 * (`fire-and-forget`). */
export type BridgeWaitMode = "standard" | "adaptive" | "fire-and-forget";

/** A Codex reasoning level. The named members are today's levels and
 * exist so editors complete them. The `string` arm keeps the type open
 * on purpose: the real list is whatever each model advertises through
 * `model/list`, and a closed union would drop a level a newer model
 * adds. Validity is decided at runtime against the live catalog. */
export type CodexEffortLevel =
  | "low"
  | "medium"
  | "high"
  | "xhigh"
  | "max"
  | "ultra"
  | "persistent"
  | (string & {});

/** The session's Codex effort, or null when none could be resolved and
 * Codex falls back to the model's own default. */
export type CodexEffortOverride = CodexEffortLevel | null;

/** The wait Claude is in while a call blocks on a Codex reply, for the
 * Claude session-token tooltip. `sync` is a fixed budget, and
 * `adaptive` extends while the turn's heartbeat stays fresh. */
export interface BridgeWaitInfo {
  target: "codex";
  timeoutSec: number;
  startedAt: number;
  mode: "sync" | "adaptive";
}

export interface BridgeStageSnapshot {
  workspacePath: string | null;
  phase: BridgePhase;
  latchedStage: BridgeStage | null;
  msInStage: number;
  ceremonyActive: boolean;
  returning: boolean;
  paused: boolean;
  heartbeat: BridgeHeartbeatInfo | null;
  waitMode: BridgeWaitMode;
  codexEffort: CodexEffortOverride;
  /** Null when no call is blocking: idle, or fire-and-forget. */
  waitInfo: BridgeWaitInfo | null;
}

/** What the widgets read bridge state through. The shared widgets
 * depend on this interface and never on the coordinator class, so the
 * shared layer imports no tool tier. */
export interface BridgeStageReader {
  snapshot(): BridgeStageSnapshot;
  /** Call `handler` on every phase or stage transition. A widget
   * re-evaluates its animation only on its own poll, and without this
   * push it would miss a dispatch that lands between polls. Returns a
   * disposer. */
  onChange(handler: () => void): { dispose(): void };
}
