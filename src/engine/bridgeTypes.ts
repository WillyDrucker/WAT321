/** The words for what the bridge is doing. They're in the engine, so the session items can show a turn
 * without knowing the bridge. */

/** Whom a prompt is for. */
export type BridgeTarget = "codex" | "opencode" | "local";

/** How Claude waits for the answer: up to a time limit, for as long as Codex shows signs of life, or not at
 * all. */
const WAIT_MODES = ["standard", "adaptive", "fire-and-forget"] as const;

export type BridgeWaitMode = (typeof WAIT_MODES)[number];

/** Undefined for a value that isn't one. Files are written by other versions too, and by hand. */
export function waitModeFrom(value: unknown): BridgeWaitMode | undefined {
  return WAIT_MODES.find((mode) => mode === value);
}

/** How far a turn is. It only goes forward. */
export const BRIDGE_STAGE_ORDER = [
  // on its way, and the backend has said nothing yet
  "dispatched",
  // the backend has it, and reads or thinks
  "received",
  // it uses a tool
  "working",
  // it writes its answer, or thinks on after its last tool
  "writing",
  "complete",
] as const;

export type BridgeStage = (typeof BRIDGE_STAGE_ORDER)[number];

export function isBridgeStage(value: unknown): value is BridgeStage {
  return (BRIDGE_STAGE_ORDER as readonly unknown[]).includes(value);
}

/** Which one of how many it is, such as `4/5`. */
export function stageNumber(stage: BridgeStage): string {
  return `${BRIDGE_STAGE_ORDER.indexOf(stage) + 1}/${BRIDGE_STAGE_ORDER.length}`;
}

/** How long the way back shows once a reply is there. */
export const RETURNING_FLAG_MS = 3_000;

/** The least time each stage shows, or two that come at once would never be seen. The first has time to
 * blink twice. */
export const STAGE_LATCH_MS: Record<BridgeStage, number> = {
  dispatched: 4_000,
  received: 3_000,
  working: 3_000,
  writing: 3_000,
  complete: RETURNING_FLAG_MS,
};

/** How long the heartbeat of a finished turn stays: enough for the status bar to show every stage. */
export const HEARTBEAT_LINGER_MS = Object.values(STAGE_LATCH_MS).reduce((sum, ms) => sum + ms, 0);

/** `pre-ceremony` is a turn nobody has heard of yet, and `ceremony` its first moments. */
export type BridgePhase = "idle" | "pre-ceremony" | "ceremony" | "stage";

/** How hard Codex thinks. The names are for the editor to complete. Which ones a model knows is what its
 * catalog says, and a new one may know others. */
export type CodexEffortLevel = "low" | "medium" | "high" | "xhigh" | "max" | "ultra" | "persistent" | (string & {});

/** Null leaves it to the model's own default. */
export type CodexEffortOverride = CodexEffortLevel | null;

/** The call that Claude is held up by. */
export interface BridgeWaitInfo {
  timeoutSec: number;
  mode: "sync" | "adaptive";
}

export interface BridgeStageSnapshot {
  workspacePath: string | null;
  phase: BridgePhase;
  /** The stage on show. */
  latchedStage: BridgeStage | null;
  returning: boolean;
  paused: boolean;
  /** The turn on show, or else the last one there's a sign of. */
  heartbeat: { target: BridgeTarget; turnStartedAt?: number } | null;
  waitMode: BridgeWaitMode;
  codexEffort: CodexEffortOverride;
  /** Null when nobody waits. */
  waitInfo: BridgeWaitInfo | null;
}

/** How the session items see the bridge. */
export interface BridgeStageReader {
  snapshot(): BridgeStageSnapshot;
  /** Tells of each change of phase or stage, so an item that rests starts moving at once. */
  onChange(handler: () => void): { dispose(): void };
}
