import { numberIn, objectIn } from "../../engine/json";
import { eventsNewestFirst, isCompaction } from "../../shared/codexSessions/rolloutEvent";

interface TokenCount {
  used: number;
  /** What the session can use, or null when Codex doesn't say. */
  window: number | null;
}

/** The newest token count in the end of a session's file. Codex itself shows the total of the last step, the
 * answer too. */
export function lastTokenCount(tail: string): TokenCount | null {
  for (const { kind, payload } of eventsNewestFirst(tail)) {
    if (kind !== "event_msg/token_count") continue;
    const info = objectIn(payload, "info");
    const step = objectIn(info, "last_token_usage");
    const used = numberIn(step, "total_tokens") ?? numberIn(step, "input_tokens");
    if (used !== null) return { used, window: numberIn(info, "model_context_window") };
  }
  return null;
}

/** When the session was last compacted, in ms, or null when the tail holds nothing of it. */
export function lastCompactAt(tail: string): number | null {
  for (const event of eventsNewestFirst(tail)) {
    if (isCompaction(event) && event.at !== null) return event.at;
  }
  return null;
}
