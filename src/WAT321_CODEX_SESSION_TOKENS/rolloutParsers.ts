import { readFirstLine, readHead } from "../engine/fs/fileReaders";
import {
  jsonlEntriesNewestFirst,
  jsonlEntriesOldestFirst,
  objectField,
  parseJsonlEntry,
  stringField,
  type JsonlEntry,
} from "../shared/sessionTokens/jsonlEntries";

/**
 * Field extractors for Codex rollouts, the `rollout-*.jsonl` files
 * under `~/.codex/sessions/YYYY/MM/DD/`. Each line is one
 * `{ type, payload }` entry, and `payload.type` names the event.
 * Nothing here classifies a turn.
 */

interface LastTokenCount {
  /** Tokens in the context window after the last turn. */
  tokens: number;
  contextWindowSize: number;
}

/** Stand-in when a `token_count` event omits `model_context_window`:
 * the usable window of the 272K-context models Codex shipped with. */
const DEFAULT_CODEX_CONTEXT_WINDOW = 258_400;

/** Entries searched for a `token_count`, which Codex writes often. */
const TOKEN_COUNT_SCAN_ENTRIES = 200;

/** The context tokens and window of the newest `token_count` event.
 * Constraint: Codex's own display shows `last_token_usage.total_tokens`,
 * the input and output of the last turn. `input_tokens` alone leaves
 * the output out, an undercount that compounds over a session, so it
 * is only the fallback. */
export function parseLastTokenCount(tail: string): LastTokenCount | null {
  let scanned = 0;
  for (const entry of jsonlEntriesNewestFirst(tail)) {
    if (++scanned > TOKEN_COUNT_SCAN_ENTRIES) break;
    const payload = objectField(entry, "payload");
    if (payload?.type !== "token_count") continue;
    const info = objectField(payload, "info");
    const lastUsage = info && objectField(info, "last_token_usage");
    if (!info || !lastUsage) continue;

    const tokens =
      typeof lastUsage.total_tokens === "number"
        ? lastUsage.total_tokens
        : typeof lastUsage.input_tokens === "number"
          ? lastUsage.input_tokens
          : null;
    if (tokens === null) continue;

    return {
      tokens,
      contextWindowSize:
        typeof info.model_context_window === "number"
          ? info.model_context_window
          : DEFAULT_CODEX_CONTEXT_WINDOW,
    };
  }
  return null;
}

/** The cwd a rollout's `session_meta` records, which matches it to a
 * workspace and labels the widget. Constraint: the whole first line is
 * read, because `session_meta` runs to tens of kilobytes and a fixed
 * head would cut it. */
export function parseCwd(rolloutPath: string): string | null {
  const firstLine = readFirstLine(rolloutPath);
  const entry = firstLine ? parseJsonlEntry(firstLine) : null;
  if (entry?.type !== "session_meta") return null;
  const payload = objectField(entry, "payload");
  return (payload && stringField(payload, "cwd")) || null;
}

/** The model and effort of one turn, both from one `turn_context` so
 * they describe the same turn. `effort` is null when it carries none. */
interface TurnContextFacts {
  model: string;
  effort: string | null;
}

/** What a `turn_context` entry names, or null for any other entry and
 * for one that names no model. */
function turnContextFacts(entry: JsonlEntry): TurnContextFacts | null {
  if (entry.type !== "turn_context") return null;
  const payload = objectField(entry, "payload");
  if (typeof payload?.model !== "string") return null;
  return { model: payload.model, effort: stringField(payload, "effort") || null };
}

/** The first turn's model and effort, from the rollout's head. A
 * session with no turn yet has only `session_meta`, which names the
 * model and no effort. The fallback for when a long turn has pushed
 * its `turn_context` out of the tail. */
export function parseFirstTurnContext(rolloutPath: string): TurnContextFacts | null {
  const head = readHead(rolloutPath, 65_536);
  if (!head) return null;
  for (const entry of jsonlEntriesOldestFirst(head, 80)) {
    const facts = turnContextFacts(entry);
    if (facts !== null) return facts;
    if (entry.type !== "session_meta") continue;
    const payload = objectField(entry, "payload");
    if (typeof payload?.model === "string") return { model: payload.model, effort: null };
  }
  return null;
}

/** The newest turn's model and effort, which follow a `/model` or an
 * effort change made mid-session. Null when the tail holds no
 * `turn_context`. */
export function parseLatestTurnContext(tail: string): TurnContextFacts | null {
  for (const entry of jsonlEntriesNewestFirst(tail)) {
    const facts = turnContextFacts(entry);
    if (facts !== null) return facts;
  }
  return null;
}

/** The first user message of a rollout head, the session title when
 * `session_index.jsonl` has no thread name for the session. */
export function extractFirstUserMessage(headContent: string): string {
  for (const entry of jsonlEntriesOldestFirst(headContent, 30)) {
    const payload = objectField(entry, "payload");
    if (payload?.type === "user_message" && typeof payload.message === "string") {
      return payload.message.trim();
    }
  }
  return "";
}

/** The time of the newest compact in a tail, in epoch ms, or null.
 * Codex writes two entries per compact, automatic or `/compact`:
 * `compacted`, which carries the replacement history, and an
 * `event_msg` of `context_compacted`. Constraint: either one counts,
 * because `compacted` can be too large a line to fit the tail, while
 * its small twin is written right after and always does. */
export function parseLastCompactTimestamp(tail: string): number | null {
  for (const entry of jsonlEntriesNewestFirst(tail)) {
    const isCompact =
      entry.type === "compacted" ||
      (entry.type === "event_msg" &&
        objectField(entry, "payload")?.type === "context_compacted");
    if (!isCompact) continue;
    // A compact entry with no readable time is passed over for an
    // older one that has it.
    const ts = Date.parse(stringField(entry, "timestamp"));
    if (!Number.isNaN(ts)) return ts;
  }
  return null;
}
