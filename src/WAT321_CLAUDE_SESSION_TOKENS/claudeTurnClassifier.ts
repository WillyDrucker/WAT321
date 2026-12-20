import {
  jsonlEntriesNewestFirst,
  objectField,
  type JsonlEntry,
} from "../shared/sessionTokens/jsonlEntries";
import { entryTimeMs, type LastEntryKind, type TurnReading } from "../shared/turnState";
import { textParts } from "./transcriptParsers";

/**
 * What the last entry of a Claude transcript tail says about its turn.
 * `readClaudeTurn` drives the activity indicator and names a completed
 * turn by its entry's time, and `isClaudeTurnComplete` is the
 * notification gate, which opens only on a real response.
 */

/** What Claude Code writes when the user interrupts a turn. Matched as
 * a substring, since the rest of the wording varies by release. */
const INTERRUPT_MARKER = "[Request interrupted";

/** What Claude Code writes as the last entry of a compact, automatic
 * or `/compact`. Constraint: that entry is a `type: "user"` one, which
 * reads as a prompt waiting for a response that never comes, so without
 * these the indicator stays on after every compact. Matched as
 * substrings, since the wording varies by release. */
const COMPACT_MARKERS = [
  "This session is being continued from a previous conversation",
  "conversation was compacted",
  "<command-name>compact</command-name>",
  "<command-name>/compact</command-name>",
  "<local-command-stdout>Compacted",
] as const;

function isCompactMarker(text: string): boolean {
  return COMPACT_MARKERS.some((marker) => text.includes(marker));
}

/** How one user or assistant entry classifies. */
function classifyEntry(entry: JsonlEntry): LastEntryKind {
  const content = objectField(entry, "message")?.content;
  if (entry.type === "user") {
    // An interrupt and a compact arrive as user entries and end the
    // turn before them. Each has its own kind, so the indicator stops
    // and the notification gate still tells them from a response.
    for (const text of textParts(content)) {
      if (text.includes(INTERRUPT_MARKER)) return "interrupted";
      if (isCompactMarker(text)) return "compact-end";
    }
    return "user";
  }
  if (!Array.isArray(content)) return "assistant-done";
  const hasToolUse = content.some(
    (part) =>
      typeof part === "object" &&
      part !== null &&
      (part as { type?: unknown }).type === "tool_use"
  );
  if (hasToolUse) return "assistant-pending";
  // Constraint: extended thinking lands as its own assistant entry
  // seconds before the text it precedes, with no tool call and no
  // text. Read as done it would fire a toast early, and the toast
  // would carry the previous turn's text.
  const hasText = textParts(content).some((text) => text.trim().length > 0);
  return hasText ? "assistant-done" : "assistant-pending";
}

/** Reads the newest user or assistant entry of a tail. Entries of any
 * other type are passed over, and a tail with neither is `unknown`. */
export function readClaudeTurn(tail: string): TurnReading {
  for (const entry of jsonlEntriesNewestFirst(tail)) {
    if (entry.type !== "user" && entry.type !== "assistant") continue;
    const kind = classifyEntry(entry);
    return { kind, completedAt: kind === "assistant-done" ? entryTimeMs(entry) : null };
  }
  return { kind: "unknown", completedAt: null };
}

export function classifyClaudeTurn(tail: string): LastEntryKind {
  return readClaudeTurn(tail).kind;
}

/** The notification gate: true only for `assistant-done`. A tool call
 * in flight, a compact, an interrupt, and an unreadable tail all stay
 * quiet, so none of them reads as "Claude finished". */
export function isClaudeTurnComplete(tail: string): boolean {
  return classifyClaudeTurn(tail) === "assistant-done";
}
