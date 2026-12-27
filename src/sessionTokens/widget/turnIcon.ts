import type { BridgeStageSnapshot } from "../../engine/bridgeTypes";
import { isPidAlive } from "../../engine/pidLiveness";
import { isTurnInFlight } from "../service/turnState";
import type { WaitingSession } from "../sessionTokenState";

/** Whether its turn still runs. FRICTION: one that broke off, as after an API error, looks the same in the
 * file. So its process has to be there, or without one its file must have grown a short while ago. */
export function isTurnLive({ turnState, pid, lastActiveAt }: WaitingSession, silentTurnMs: number, now: number): boolean {
  if (!isTurnInFlight(turnState)) return false;
  return pid === undefined ? now - lastActiveAt < silentTurnMs : isPidAlive(pid);
}

interface IconInput {
  provider: "Claude" | "Codex";
  /** Its logo. */
  icon: string;
  bridge: BridgeStageSnapshot;
  isTurnLive: boolean;
  /** Claude is held up by a call to OpenCode or the local model. */
  waitsForOpenCode: boolean;
  now: number;
}

/** The icon of this moment: two that take turns while something happens, or else the logo. */
export function pickIcon({ provider, icon, bridge, isTurnLive, waitsForOpenCode, now }: IconInput): string {
  const isClaude = provider === "Claude";
  if (waitsForOpenCode && bridge.phase === "idle") return blink(now, "$(blank)", icon);

  // Nobody waits for a prompt that's only sent off, and Codex has no part in one for another model.
  const target = bridge.heartbeat?.target ?? "codex";
  const isInBridgeTurn = bridge.phase !== "idle" && (isClaude ? bridge.waitMode !== "fire-and-forget" : target === "codex");
  if (isInBridgeTurn) {
    if (bridge.phase === "pre-ceremony") return blink(now, "$(blank)", icon);
    if (bridge.phase === "ceremony") {
      const elapsed = now - (bridge.heartbeat?.turnStartedAt ?? now);
      return isClaude ? busy(elapsed) : connecting(elapsed);
    }
    if (isClaude) return blink(now, "$(blank)", icon);
    // Until Codex has the prompt there's nothing in its file, and it would look idle.
    if (bridge.latchedStage === "dispatched") return connecting(now);
  }
  return isTurnLive ? busy(now) : icon;
}

const busy = (at: number): string => blink(at, "$(comment)", "$(comment-discussion-quote)");
const connecting = (at: number): string => blink(at, "$(debug-disconnect)", "$(debug-connected)");

/** One second each. */
function blink(at: number, even: string, odd: string): string {
  return Math.floor(at / 1000) % 2 === 0 ? even : odd;
}
