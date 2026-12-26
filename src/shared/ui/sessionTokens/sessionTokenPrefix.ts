import type { BridgeStageSnapshot } from "../../../engine/bridgeTypes";
import { isPidAlive } from "../../../engine/pidLiveness";
import { isTurnInFlight } from "../../turnState";
import type {
  SessionTokenRenderData,
  SessionTokenWidgetDescriptor,
} from "./sessionTokenTypes";

/**
 * Which codicon leads a session-token widget on a given frame, and
 * whether a turn still counts as alive. The order: a Claude wait on an
 * OpenCode call, then the bridge's ceremony and stage animation, then
 * the provider's own turn indicator.
 */

/** The activity window of a session no process backs. It is wider than
 * a process-backed one, because the last write is then the only sign
 * that a turn goes on between tool calls. */
const NO_PID_FALLBACK_MS = 30_000;

/** How long after the last write a session counts as active. With a
 * process it is the descriptor's short window. Without one it is the
 * provider's silent-turn ceiling when one is passed, else the
 * no-process window. */
export function effectiveActiveThresholdMs(
  pid: number | undefined,
  pidThresholdMs: number | undefined,
  silentTurnCeilingMs?: number
): number {
  if (pid !== undefined && pidThresholdMs !== undefined) return pidThresholdMs;
  return silentTurnCeilingMs ?? NO_PID_FALLBACK_MS;
}

/** True while a turn is in progress and still looks alive: its process
 * answers, or the session file was written inside the turn's window.
 * Constraint: without the write check a stale `assistant-pending` tail,
 * as an API error or a cold launch leaves behind, would animate forever. */
export function isTurnLive<TState extends { status: string }>(
  data: Pick<SessionTokenRenderData, "turnState" | "pid" | "lastWriteMs">,
  descriptor: SessionTokenWidgetDescriptor<TState>,
  now: number
): boolean {
  if (!isTurnInFlight(data.turnState)) return false;
  if (data.pid !== undefined && isPidAlive(data.pid)) return true;
  const window = effectiveActiveThresholdMs(
    data.pid,
    descriptor.activeThresholdMs,
    descriptor.silentTurnCeilingMs
  );
  return now - data.lastWriteMs < window;
}

interface PickPrefixArgs<TState extends { status: string }> {
  descriptor: SessionTokenWidgetDescriptor<TState>;
  snapshot: BridgeStageSnapshot;
  now: number;
  /** `isTurnLive` for this frame. */
  turnLive: boolean;
  /** True while a Claude call is blocked on an OpenCode or local reply. */
  openCodeActive: boolean;
}

/** Two codicons that swap once a second. */
function blink(now: number, even: string, odd: string): string {
  return Math.floor(now / 1000) % 2 === 0 ? even : odd;
}

export function pickPrefix<TState extends { status: string }>(
  args: PickPrefixArgs<TState>
): string {
  const { descriptor: d, snapshot, now, turnLive, openCodeActive } = args;
  const isClaude = d.provider === "Claude";

  // An OpenCode or local call does not pass through the bridge's
  // stages, so Claude's wait on it shows as a blink of its own.
  if (openCodeActive && snapshot.phase === "idle") return blink(now, "$(blank)", "$(claude)");

  // Fire-and-forget returns Claude's call at once, so the Claude widget
  // skips the bridge animation and shows its own turn. The Codex widget
  // skips it when the dispatch went to another backend.
  const skipsBridge = isClaude
    ? snapshot.waitMode === "fire-and-forget"
    : snapshot.heartbeat !== null && snapshot.heartbeat.target !== "codex";

  if (snapshot.phase !== "idle" && !skipsBridge) {
    if (snapshot.phase === "pre-ceremony") return blink(now, "$(blank)", d.idlePrefix);
    if (snapshot.ceremonyActive) {
      const elapsed = now - (snapshot.heartbeat?.turnStartedAt ?? now);
      // Claude just dispatched, so its own frames read as still
      // working. Codex has not acknowledged the turn yet, which the
      // connecting pair shows.
      if (isClaude) {
        return d.activeFrames[Math.floor(elapsed / d.activeStepMs) % d.activeFrames.length];
      }
      return blink(elapsed, "$(debug-disconnect)", "$(debug-connected)");
    }
    // Claude's call is blocked on the reply.
    if (isClaude) return blink(now, "$(blank)", "$(claude)");
    // Constraint: at the first stage no rollout exists yet, so the
    // turn indicator below would read idle. The connecting pair
    // carries the handoff until the rollout is alive.
    if (snapshot.latchedStage === "dispatched") {
      return blink(now, "$(debug-disconnect)", "$(debug-connected)");
    }
  }

  if (!turnLive || d.activeFrames.length === 0) return d.idlePrefix;
  return d.activeFrames[Math.floor(now / d.activeStepMs) % d.activeFrames.length];
}
