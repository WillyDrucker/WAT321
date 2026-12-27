import { type JsonObject, jsonLinesNewestFirst, objectIn, textIn, timeIn } from "../../engine/json";
import { isCacheRebuild, REBUILD_MIN_TOKENS } from "../cacheRebuild";
import type { UsageCounts } from "../sessionTokenState";
import { partsOf, usageIn } from "./transcriptParsers";

/** Claude keeps the cache for five minutes. A prompt that comes later has to fill it anew. */
const CACHE_LIFE_MS = 5 * 60_000;
/** What a tool returned is large enough to be the reason. */
const LARGE_RESULT_CHARS = 50_000;
const ANSWERS_BACK = 10;

interface Answer {
  id: string;
  at: number;
  usage: UsageCounts;
  /** What Claude was given before. Null right after another answer. */
  prompt: { at: number | null; resultChars: number } | null;
}

/** Says for the tooltip when the prompt cache was last filled anew, and why. It goes by the same rule as the
 * banner. `loadId` is the answer that did it after a compaction, see `findLoad`. */
export function describeLastCacheEvent(tail: string, loadId: string | null): string {
  const answers = newestAnswers(tail, ANSWERS_BACK);
  if (answers.length === 0) return "No recent activity";
  for (const [i, { id, usage, prompt }] of answers.entries()) {
    const ago = i === 0 ? "this turn" : i === 1 ? "1 turn ago" : `${i} turns ago`;
    if (id === loadId) return `LOAD - post-compact rebuild (${ago})`;
    if (!isCacheRebuild(usage)) continue;
    const before = answers.at(i + 1);
    const pauseMs = before && prompt?.at ? prompt.at - before.at : 0;
    if (pauseMs > CACHE_LIFE_MS) return `MISS - TTL expiration (~${Math.round(pauseMs / 60_000)} min gap, ${ago})`;
    if (prompt !== null && prompt.resultChars >= LARGE_RESULT_CHARS) {
      return `MISS - large tool payload (~${Math.round(prompt.resultChars / 1024)} KB tool result, ${ago})`;
    }
    // The file doesn't say more. It can be a tool that changed, or Claude Code itself.
    return `MISS - prefix rebuilt (${ago}). Not a TTL gap, large payload, or compact, so likely a tool schema or system-prompt change.`;
  }
  return "Clean";
}

/** The first answer after a compaction that filled the cache, or null while there's none. What's left after a
 * compaction is still read from the cache, so only the size counts. */
export function findLoad(tail: string, compactedAt: number): string | null {
  const loads = newestAnswers(tail, Infinity).filter(({ at, usage }) => at > compactedAt && usage.cacheCreation >= REBUILD_MIN_TOKENS);
  return loads.at(-1)?.id ?? null;
}

/** The newest first. FRICTION: each part of an answer is a line of its own, and what a tool returned can stand
 * between two of them. */
function newestAnswers(tail: string, most: number): Answer[] {
  const answers: Answer[] = [];
  let isPromptNext = false;
  for (const line of jsonLinesNewestFirst(tail)) {
    const last = answers.at(-1);
    if (line.type === "user" && isPromptNext && last !== undefined) last.prompt = promptOf(line);
    if (line.type === "user") isPromptNext = false;
    if (line.type !== "assistant") continue;
    const usage = usageIn(line);
    const at = timeIn(line, "timestamp");
    isPromptNext = usage !== null && at !== null;
    if (usage === null || at === null) continue;
    const id = textIn(objectIn(line, "message"), "id") ?? String(at);
    if (id === last?.id) Object.assign(last, { at, prompt: null });
    else if (answers.length === most) break;
    else answers.push({ id, at, usage, prompt: null });
  }
  return answers;
}

function promptOf(line: JsonObject): Answer["prompt"] {
  const results = partsOf(objectIn(line, "message")?.content, "tool_result");
  const chars = results.map(({ content }) => (typeof content === "string" ? content : (JSON.stringify(content) ?? "")).length);
  return { at: timeIn(line, "timestamp"), resultChars: chars.reduce((sum, count) => sum + count, 0) };
}
