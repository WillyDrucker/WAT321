/**
 * Reads the entries of a JSONL transcript or rollout from a head or a
 * tail of its text. A blank line and a line that is not a JSON object
 * are skipped and never thrown on: a tail can open in the middle of a
 * line, and the last line can be mid-write.
 */

export type JsonlEntry = Record<string, unknown>;

/** One line as an entry, or null when it is not a JSON object. */
export function parseJsonlEntry(line: string): JsonlEntry | null {
  try {
    const parsed: unknown = JSON.parse(line);
    return typeof parsed === "object" && parsed !== null
      ? (parsed as JsonlEntry)
      : null;
  } catch {
    return null;
  }
}

/** The entries of `text`, newest first. */
export function* jsonlEntriesNewestFirst(text: string): Generator<JsonlEntry> {
  const lines = text.split("\n");
  for (let i = lines.length - 1; i >= 0; i--) {
    const entry = parseJsonlEntry(lines[i]);
    if (entry !== null) yield entry;
  }
}

/** The entries in the first `maxLines` lines of `text`, oldest first. */
export function* jsonlEntriesOldestFirst(
  text: string,
  maxLines: number
): Generator<JsonlEntry> {
  const lines = text.split("\n");
  const end = Math.min(lines.length, maxLines);
  for (let i = 0; i < end; i++) {
    const entry = parseJsonlEntry(lines[i]);
    if (entry !== null) yield entry;
  }
}

/** A field that holds an object, such as an entry's `message` or
 * `payload`, or undefined when it holds anything else. */
export function objectField(record: JsonlEntry, key: string): JsonlEntry | undefined {
  const value = record[key];
  return typeof value === "object" && value !== null
    ? (value as JsonlEntry)
    : undefined;
}

/** A field that holds a string, or "" when it holds anything else. */
export function stringField(record: JsonlEntry, key: string): string {
  const value = record[key];
  return typeof value === "string" ? value : "";
}
