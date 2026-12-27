import { type JsonObject, jsonLinesNewestFirst, objectIn, timeIn } from "../../engine/json";
import { type LastEntryKind, type TurnReading, UNREAD_TURN } from "../service/turnState";
import { partsOf, textsIn } from "./transcriptParsers";

/** What Claude Code writes in the user's name when they stop a turn. The rest changes with the version. */
const INTERRUPT_MARK = "[Request interrupted";

/** The same for a compaction. FRICTION: they look like prompts that never get an answer, so the icon would
 * go on moving after each one. */
const COMPACT_MARKS = [
  "This session is being continued from a previous conversation",
  "conversation was compacted",
  "<command-name>compact</command-name>",
  "<command-name>/compact</command-name>",
  "<local-command-stdout>Compacted",
];

/** Reads what the end of a transcript says of its turn. */
export function readClaudeTurn(tail: string): TurnReading {
  for (const line of jsonLinesNewestFirst(tail)) {
    if (line.type !== "user" && line.type !== "assistant") continue;
    const kind = kindOf(line);
    return { kind, completedAt: kind === "assistant-done" ? timeIn(line, "timestamp") : null };
  }
  return UNREAD_TURN;
}

function kindOf(line: JsonObject): LastEntryKind {
  const message = objectIn(line, "message");
  const texts = textsIn(message?.content);
  if (line.type === "user") {
    if (texts.some((text) => text.includes(INTERRUPT_MARK))) return "interrupted";
    return texts.some((text) => COMPACT_MARKS.some((mark) => text.includes(mark))) ? "compact-end" : "user";
  }
  // FRICTION: each part of a message is a line of its own, and what Claude thinks and says comes ahead of the
  // tool it calls. Only a line with text ends the turn, and only if its message calls no tool.
  if (message?.stop_reason === "tool_use" || partsOf(message?.content, "tool_use").length > 0) return "assistant-pending";
  return texts.some((text) => text.trim() !== "") ? "assistant-done" : "assistant-pending";
}
