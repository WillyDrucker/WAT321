import {
  jsonlEntriesNewestFirst,
  objectField,
  type JsonlEntry,
} from "../shared/sessionTokens/jsonlEntries";
import { entryTimeMs, type LastEntryKind, type TurnReading } from "../shared/turnState";

/**
 * What the last meaningful entry of a Codex rollout tail says about
 * its turn. The two readers lean opposite ways on purpose:
 * `readCodexTurn` leans idle and drives the activity indicator, and
 * `isCodexTurnComplete` leans done and is the notification gate.
 */

/** How one entry settles the turn, or null for bookkeeping such as
 * `token_count`, `turn_context`, and tool output. */
function settles(entry: JsonlEntry): LastEntryKind | null {
  const payload = objectField(entry, "payload");
  const ptype = payload?.type;

  if (entry.type === "event_msg" && ptype === "task_complete") {
    return "assistant-done";
  }
  // The user's Esc or Ctrl+C. The turn is over, and the notification
  // gate stays shut: "Codex finished" would misreport a cancel.
  if (entry.type === "event_msg" && ptype === "turn_aborted") {
    return "interrupted";
  }

  // Constraint: only a `final_answer` message ends the turn. Codex
  // also writes `commentary` messages mid-turn ("I'll look into X
  // first"), and reading one as done would flicker the indicator
  // idle before the next tool call.
  if (entry.type === "event_msg" && ptype === "agent_message") {
    return payload?.phase === "final_answer" ? "assistant-done" : "assistant-pending";
  }
  // A `response_item` message carries no phase, so it cannot be told
  // from commentary and reads as pending.
  if (entry.type === "response_item" && ptype === "message" && payload?.role === "assistant") {
    return "assistant-pending";
  }
  if (entry.type === "response.output_text.done") return "assistant-done";
  if (entry.type === "message" && payload?.role === "assistant") return "assistant-pending";

  if (ptype === "user_message") return "user";

  // A tool in flight. Codex names its calls by tool (`function_call`,
  // `web_search_call`, `local_shell_call`, and more), so any `_call`
  // under a `response_item` counts.
  if (ptype === "tool_call" || ptype === "function_call") return "assistant-pending";
  if (entry.type === "response_item" && typeof ptype === "string" && ptype.endsWith("_call")) {
    return "assistant-pending";
  }

  // Reasoning with no later message: the model is still thinking.
  if (entry.type === "response_item" && ptype === "reasoning") return "assistant-pending";
  return null;
}

/** Reads the newest entry that settles the turn. A tail with nothing
 * that settles it is `unknown`, which the indicator reads as idle, so
 * it never stays on when the state cannot be told. */
export function readCodexTurn(tail: string): TurnReading {
  for (const entry of jsonlEntriesNewestFirst(tail)) {
    const kind = settles(entry);
    if (kind === null) continue;
    return { kind, completedAt: kind === "assistant-done" ? entryTimeMs(entry) : null };
  }
  return { kind: "unknown", completedAt: null };
}

export function classifyCodexTurn(tail: string): LastEntryKind {
  return readCodexTurn(tail).kind;
}

/** The notification gate. Constraint: `unknown` counts as complete, so
 * a tail with nothing that settles the turn never loses a toast. A
 * prompt waiting, a tool in flight, and an interrupt keep it shut. */
export function isCodexTurnComplete(tail: string): boolean {
  const state = readCodexTurn(tail).kind;
  return state === "assistant-done" || state === "unknown";
}
