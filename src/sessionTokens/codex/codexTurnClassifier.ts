import { eventsNewestFirst, isPrompt, messageIn, type RolloutEvent } from "../../shared/codexSessions/rolloutEvent";
import { type LastEntryKind, type TurnReading, UNREAD_TURN } from "../service/turnState";

/** What a line says of its turn, or null when it says nothing, such as a token count or a tool's output. */
function kindOf(event: RolloutEvent): LastEntryKind | null {
  const { kind } = event;
  if (kind === "event_msg/task_complete") return "assistant-done";
  // The user stopped it, and a toast would say that Codex is done.
  if (kind === "event_msg/turn_aborted") return "interrupted";
  if (kind === "event_msg/task_started" || isPrompt(event)) return "user";
  const isAtWork = kind === "response_item/reasoning" || /^response_item\/\w+_call$/.test(kind) || messageIn(event) !== null;
  return isAtWork ? "assistant-pending" : null;
}

/** Reads what the end of a session's file says of its turn. FRICTION: only `task_complete` ends one. Codex can
 * go on for minutes after its final answer, such as when the user added something to the running turn. */
export function readCodexTurn(tail: string): TurnReading {
  for (const event of eventsNewestFirst(tail)) {
    const kind = kindOf(event);
    if (kind !== null) return { kind, completedAt: kind === "assistant-done" ? event.at : null };
  }
  return UNREAD_TURN;
}
