/**
 * The Epic Handshake bridge state vocabulary: turn stage, phase, wait
 * mode, and the snapshot the coordinator publishes.
 * Lives in the engine layer so eventHub's `bridge.*` event payloads can
 * reference these names without importing from the EH tool tier (which
 * would invert the dependency graph).
 *
 * The concrete `BridgeStageCoordinator` class lives under
 * `WAT321_EPIC_HANDSHAKE/` because bridge state is single-tool, not
 * cross-cutting. Engine owns only the type contract + event surface -
 * the EH tier owns the implementation and lifecycle.
 */

export type BridgePhase =
  | "idle"
  | "pre-ceremony"
  | "ceremony"
  | "stage";

/** Canonical Epic Handshake turn stage. Monotonic: a turn never
 * regresses to an earlier stage. Drives the numbered glyph walk, the
 * heartbeat files, and the adaptive dispatcher's budget windows. */
export type BridgeStage =
  /** Envelope written to the Codex inbox, dispatcher has not yet acked. */
  | "dispatched"
  /** `task_started` seen in rollout OR `turn/started` RPC notification. */
  | "received"
  /** Any `function_call` OR `reasoning` event observed in rollout. */
  | "working"
  /** `agent_message phase=final_answer` observed in rollout. */
  | "writing"
  /** `task_complete` in rollout OR `turn/completed` RPC notification. */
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

/** The heartbeat subset the snapshot exposes. The full `Heartbeat`
 * lives in `engine/heartbeat/heartbeatTypes.ts` - status-bar widgets
 * only need `turnStartedAt` to compute ceremony elapsed-since-start
 * plus `target` to suppress their debug ceremony on off-target
 * dispatches, so the structural subset is all the snapshot carries. */
interface BridgeHeartbeatInfo {
  turnStartedAt?: number;
  /** Backend producing this heartbeat. Lets a session-tokens widget
   * filter ceremony / stage-driven animations to its own provider so
   * the Codex widget stops playing `debug-disconnect`/`debug-connected`
   * during a non-Codex (Big Pickle / Local LLM) dispatch. */
  target: BridgeTarget;
}

/** Active wait mode at snapshot time. Drives downstream widget
 * behavior that depends on whether Claude's MCP call is blocked
 * waiting for the bridge reply (`adaptive` / `standard`) or already
 * returned (`fire-and-forget`). Surfaced through the bridge stage
 * snapshot so widgets in shared/ui don't have to import from the
 * EH tier to read it. */
export type BridgeWaitMode = "standard" | "adaptive" | "fire-and-forget";

/** A Codex reasoning level.
 *
 * THE canonical home for this shape. `engine` is the lowest tier that
 * needs it, so the EH tier and `shared/ui` both import it here rather
 * than each declaring their own copy.
 *
 * The named members are the levels shipping today and exist so editors
 * complete them. The trailing `string` arm keeps the type OPEN, because
 * the authoritative list is whatever each model advertises under
 * `supportedReasoningEfforts` from the `model/list` RPC, not anything
 * WAT321 declares. A closed union would silently drop a level a newer
 * model advertises. Validity is decided at runtime
 * against the live catalog, never by this type. */
export type CodexEffortLevel =
  | "low"
  | "medium"
  | "high"
  | "xhigh"
  | "max"
  | "ultra"
  | "persistent"
  | (string & {});

/** Codex per-turn effort, session-scoped and stored on the session's
 * `BridgeThreadRecord`. Null means "no level could be resolved" -
 * Codex then falls back to the model's own `defaultReasoningEffort`.
 * Surfaced through the snapshot so the Codex session-tokens tooltip
 * can render the effective effort without importing from the EH tier. */
export type CodexEffortOverride = CodexEffortLevel | null;

/** Wait-budget surface for the in-flight bridge dispatch. Populated
 * when `channel.mjs` is blocking on a Codex reply. The Claude session-
 * tokens tooltip reads `timeoutSec` to render a "Waiting on Codex: Ns"
 * line so the user knows how long Claude will hold for. `mode`
 * distinguishes sync (fixed budget) from adaptive (extends while the
 * dispatcher heartbeat stays fresh) so the tooltip can render the
 * right wait shape. Null when no wait is in flight. */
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
  /** Active wait info when Claude is currently blocking on a Codex
   * reply. Lets the Claude session-tokens tooltip surface the wait
   * budget. Null when idle, fire-and-forget, or otherwise not blocking. */
  waitInfo: BridgeWaitInfo | null;
}

/** Reader contract widgets consume. Implemented by the EH-tier
 * `BridgeStageCoordinator`. Status-bar widgets in shared/ui depend on
 * this interface, never on the concrete class, so the shared layer
 * does not import from a tool tier. */
export interface BridgeStageReader {
  snapshot(): BridgeStageSnapshot;
  /** Subscribe to phase + stage transitions. Widgets that gate their
   * own animation ticker on bridge state need this push signal because
   * they only re-evaluate `animationsActive()` inside their `update()`
   * path, which fires on the underlying service's poll cadence.
   * Without a push, the very first bridge dispatch after a cold launch
   * lands between service polls and the widget never starts ticking
   * for the ceremony / stage walk. Returns a disposer. */
  onChange(handler: () => void): { dispose(): void };
}
