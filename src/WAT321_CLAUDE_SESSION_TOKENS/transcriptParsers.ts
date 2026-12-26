import { readHead } from "../engine/fs/fileReaders";
import {
  jsonlEntriesNewestFirst,
  jsonlEntriesOldestFirst,
  objectField,
  stringField,
  type JsonlEntry,
} from "../shared/sessionTokens/jsonlEntries";

/**
 * Field extractors for Claude Code's `.jsonl` transcripts: the last
 * usage, the last assistant text, the cwd, and the first human prompt.
 * Nothing here aggregates a turn or classifies one.
 */

/** The head read for a transcript's opening entries. Constraint: the
 * default head is too small. A session opened with a slash command lays
 * down control entries and command arguments first, so the first entry
 * with a `cwd` or a human prompt can sit well past 8 KB. */
const OPENING_HEAD_BYTES = 32_768;
const OPENING_SCAN_LINES = 40;

/** The text of a message `content`: the string itself, or the `text`
 * of each `{ type: "text" }` part of a list. */
export function textParts(content: unknown): string[] {
  if (typeof content === "string") return [content];
  if (!Array.isArray(content)) return [];
  const texts: string[] = [];
  for (const part of content) {
    if (typeof part !== "object" || part === null) continue;
    const { type, text } = part as { type?: unknown; text?: unknown };
    if (type === "text" && typeof text === "string") texts.push(text);
  }
  return texts;
}

function firstText(content: unknown): string | null {
  return textParts(content).find((text) => text.length > 0) ?? null;
}

/** The token counts of a `message.usage` block, a missing one as 0. */
export interface UsageCounts {
  input: number;
  cacheCreation: number;
  cacheRead: number;
  output: number;
}

export function usageCounts(usage: JsonlEntry): UsageCounts {
  const count = (key: string): number => {
    const value = usage[key];
    return typeof value === "number" ? value : 0;
  };
  return {
    input: count("input_tokens"),
    cacheCreation: count("cache_creation_input_tokens"),
    cacheRead: count("cache_read_input_tokens"),
    output: count("output_tokens"),
  };
}

interface LastUsage {
  /** Tokens the response left in context: its input, both cache
   * counts, and its output. */
  contextTokens: number;
  modelId: string;
  /** Reasoning effort the entry ran at, or null when Claude Code wrote
   * none: a model without effort levels, or an older release. */
  effort: string | null;
  /** Claude Code release that wrote the entry, null when it names none. */
  cliVersion: string | null;
}

/** The usage of the newest assistant entry that carries one. A compact
 * or a long tool result can leave that entry deep in the tail, so the
 * whole tail is searched. Constraint: Claude Code records an API error,
 * a usage limit, and a turn that needs no answer as replies of its own
 * with every count at zero, so a zero stands only with no other there. */
export function parseLastUsage(tail: string): LastUsage | null {
  let placeholder: LastUsage | null = null;
  for (const entry of jsonlEntriesNewestFirst(tail)) {
    if (entry.type !== "assistant") continue;
    const message = objectField(entry, "message");
    const usage = message && objectField(message, "usage");
    if (!message || !usage) continue;

    const counts = usageCounts(usage);
    const reading: LastUsage = {
      contextTokens:
        counts.input + counts.cacheCreation + counts.cacheRead + counts.output,
      modelId: stringField(message, "model") || stringField(entry, "model"),
      // Claude Code stamps an entry with the effort its request was sent
      // at, and with `perTurnEffort` when the effort rides inside the
      // conversation. The first is the level that ran, so it wins.
      effort: stringField(entry, "effort") || stringField(entry, "perTurnEffort") || null,
      cliVersion: stringField(entry, "version") || null,
    };
    if (reading.contextTokens > 0) return reading;
    placeholder ??= reading;
  }
  return placeholder;
}

/** The text of the newest assistant entry that has any, for toast
 * previews. "" when the tail holds none. */
export function parseLastAssistantText(tail: string): string {
  for (const entry of jsonlEntriesNewestFirst(tail)) {
    if (entry.type !== "assistant") continue;
    const message = objectField(entry, "message");
    if (!message) continue;
    const text = firstText(message.content);
    if (text !== null) return text;
  }
  return "";
}

/** The cwd a transcript was recorded in, from its opening entries, or
 * null when the file cannot be read or names none. */
export function parseCwd(path: string): string | null {
  const head = readHead(path, OPENING_HEAD_BYTES);
  if (!head) return null;
  for (const entry of jsonlEntriesOldestFirst(head, OPENING_SCAN_LINES)) {
    const cwd = stringField(entry, "cwd");
    if (cwd.length > 0) return cwd;
  }
  return null;
}

/** How the scaffolding of a slash command opens. Claude Code records it
 * as `type: "user"` entries ahead of the human's prompt: a caveat, the
 * command envelope, and the command's output. Matched as prefixes, so a
 * change of wording after them does not let one through as a title. */
const SYNTHETIC_USER_PREFIXES = [
  "<local-command-caveat>",
  "Caveat: The messages below were generated",
  "<command-name>",
  "<command-message>",
  "<command-args>",
  "<command-contents>",
  "<local-command-stdout>",
] as const;

function isSyntheticUserText(text: string): boolean {
  const head = text.trimStart();
  return SYNTHETIC_USER_PREFIXES.some((prefix) => head.startsWith(prefix));
}

/** The first human prompt of a transcript, used as the session title.
 * "" when its opening entries hold none yet. */
export function parseFirstUserMessage(path: string): string {
  const head = readHead(path, OPENING_HEAD_BYTES);
  if (!head) return "";
  for (const entry of jsonlEntriesOldestFirst(head, OPENING_SCAN_LINES)) {
    // `isMeta` marks Claude Code's own bookkeeping turns.
    if (entry.type !== "user" || entry.isMeta === true) continue;
    const message = objectField(entry, "message");
    if (!message) continue;
    const text = firstText(message.content);
    if (text === null || isSyntheticUserText(text)) continue;
    return text;
  }
  return "";
}
