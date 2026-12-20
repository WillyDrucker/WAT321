import {
  getPayloadType,
  splitLines,
  tryParseEntry,
} from "./rolloutEntry";

/**
 * Where the current turn begins in a Codex rollout tail. One home, so
 * the stage parser and the reply recovery see the same boundary.
 */

/** The lines of the most recent turn. A turn begins at a
 * `task_started` event, and everything before the last one is dropped.
 * With no such event in the tail, the tail comes back whole. */
export function extractCurrentTurn(tail: string): string {
  const lines = splitLines(tail);
  for (let i = lines.length - 1; i >= 0; i--) {
    const entry = tryParseEntry(lines[i]);
    if (!entry) continue;
    if (
      entry.type === "event_msg" &&
      getPayloadType(entry) === "task_started"
    ) {
      return lines.slice(i).join("\n");
    }
  }
  return tail;
}
