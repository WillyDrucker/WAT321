import { readHead } from "../../engine/fs/fileReaders";
import { isJsonObject, type JsonObject, jsonLines, jsonLinesNewestFirst, numberIn, objectIn, textIn, timeIn } from "../../engine/json";
import type { UsageCounts } from "../sessionTokenState";

/** Readers for Claude Code's session files, the transcripts. */

/** A session that began with a command has that at its top, with all it was given. */
const HEAD_BYTES = 32_768;
const HEAD_LINES = 40;

/** What a slash command writes in the user's name, ahead of what the user typed. Only the start is compared,
 * since the rest changes with the version. */
const COMMAND_MARKS = [
  "<local-command-caveat>",
  "Caveat: The messages below were generated",
  "<command-name>",
  "<command-message>",
  "<command-args>",
  "<command-contents>",
  "<local-command-stdout>",
];

/** The texts of a message, which has one or a list of parts. */
export function textsIn(content: unknown): string[] {
  if (typeof content === "string") return [content];
  return partsOf(content, "text").flatMap((part) => textIn(part, "text") ?? []);
}

/** The parts of one kind in a message, such as `thinking` or `tool_use`. */
export function partsOf(content: unknown, type: string): JsonObject[] {
  return Array.isArray(content) ? content.filter(isJsonObject).filter((part) => part.type === type) : [];
}

/** The tokens of an answer, or null when it has none. */
export function usageIn(answer: JsonObject): UsageCounts | null {
  const usage = objectIn(objectIn(answer, "message"), "usage");
  if (usage === null) return null;
  return {
    input: numberIn(usage, "input_tokens") ?? 0,
    cacheCreation: numberIn(usage, "cache_creation_input_tokens") ?? 0,
    cacheRead: numberIn(usage, "cache_read_input_tokens") ?? 0,
    output: numberIn(usage, "output_tokens") ?? 0,
  };
}

interface LastUsage {
  /** All that the answer left in the context. */
  contextTokens: number;
  modelId: string;
  /** Null for a model without levels, and from an older Claude Code. */
  effort: string | null;
  /** The version of the Claude Code that wrote it. */
  cliVersion: string | null;
  /** When it was written, in ms. */
  recordedAt: number | null;
}

/** The tokens of the newest answer. FRICTION: Claude Code writes an API error, a limit and a turn that needs
 * no answer as answers of their own with no tokens. So a zero only counts when there's nothing else. */
export function parseLastUsage(tail: string): LastUsage | null {
  let empty: LastUsage | null = null;
  for (const line of jsonLinesNewestFirst(tail)) {
    const usage = line.type === "assistant" ? usageIn(line) : null;
    if (usage === null) continue;
    const found: LastUsage = {
      contextTokens: usage.input + usage.cacheCreation + usage.cacheRead + usage.output,
      modelId: textIn(objectIn(line, "message"), "model") ?? textIn(line, "model") ?? "",
      // The first one is what the request was sent with. The other only stands in the conversation.
      effort: textIn(line, "effort") ?? textIn(line, "perTurnEffort"),
      cliVersion: textIn(line, "version"),
      recordedAt: timeIn(line, "timestamp"),
    };
    if (found.contextTokens > 0) return found;
    empty ??= found;
  }
  return empty;
}

/** What Claude said last, or "". */
export function parseLastAssistantText(tail: string): string {
  for (const line of jsonLinesNewestFirst(tail)) {
    const text = line.type === "assistant" ? firstText(line) : null;
    if (text !== null) return text;
  }
  return "";
}

export interface Compaction {
  at: number;
  /** The user asked for it. */
  isManual: boolean;
}

/** The newest compaction, or null when the tail holds none. */
export function parseLastCompaction(tail: string): Compaction | null {
  for (const line of jsonLinesNewestFirst(tail)) {
    const at = line.subtype === "compact_boundary" ? timeIn(line, "timestamp") : null;
    if (at !== null) return { at, isManual: objectIn(line, "compactMetadata")?.trigger === "manual" };
  }
  return null;
}

/** The folder a session was in, or null when its file doesn't say. */
export function parseCwd(path: string): string | null {
  for (const line of headOf(path)) {
    const cwd = textIn(line, "cwd");
    if (cwd !== null) return cwd;
  }
  return null;
}

/** The first thing the user typed, which is the session's title. "" when it isn't there yet. */
export function parseFirstUserMessage(path: string): string {
  for (const line of headOf(path)) {
    // `isMeta` is what Claude Code writes for itself.
    const text = line.type === "user" && line.isMeta !== true ? firstText(line) : null;
    if (text !== null && !COMMAND_MARKS.some((mark) => text.trimStart().startsWith(mark))) return text;
  }
  return "";
}

function headOf(path: string): Generator<JsonObject> {
  return jsonLines(readHead(path, HEAD_BYTES) ?? "", HEAD_LINES);
}

function firstText(line: JsonObject): string | null {
  return textsIn(objectIn(line, "message")?.content).find((text) => text !== "") ?? null;
}
