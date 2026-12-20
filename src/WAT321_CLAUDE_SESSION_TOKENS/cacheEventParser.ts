import {
  jsonlEntriesNewestFirst,
  objectField,
  type JsonlEntry,
} from "../shared/sessionTokens/jsonlEntries";
import {
  CACHE_REBUILD_CREATION_MIN,
  CACHE_REBUILD_RATIO_DENOM,
} from "../shared/ui/sessionTokens/sessionTokenCacheBannerLatch";
import type { CacheEvent } from "../shared/ui/sessionTokens/sessionTokenTypes";
import { usageCounts } from "./transcriptParsers";

/**
 * Names the most recent prompt-cache event in a Claude transcript tail,
 * for the tooltip. A turn rebuilt the cache when it wrote at least
 * `CACHE_REBUILD_CREATION_MIN` tokens and `CACHE_REBUILD_RATIO_DENOM`
 * times what it read. Those are the banner latch's own thresholds, so
 * the tooltip and the banner never disagree. A rebuild is a LOAD after
 * a compact, else a MISS with the likeliest cause.
 */

/** A prompt this long after the previous response lost its cache. */
const CACHE_TTL_GAP_MS = 5 * 60 * 1000;
/** A tool result this large counts as the cause of a rebuild. */
const LARGE_TOOL_RESULT_BYTES = 50_000;

interface TurnRecord {
  assistantTs: number;
  cacheCreation: number;
  cacheRead: number;
  userTs: number | null;
  isPostCompact: boolean;
  toolResultBytes: number;
}

export function parseMostRecentCacheEvent(
  tail: string,
  lookback = 10
): CacheEvent {
  const turns = collectRecentTurns(tail, lookback);

  // turns[0] is the most recent assistant turn.
  for (let i = 0; i < turns.length; i++) {
    const t = turns[i];
    if (t.cacheCreation < CACHE_REBUILD_CREATION_MIN) continue;
    const ago = describeTurnsAgo(i);

    // A rebuild after a compact qualifies on the creation floor alone,
    // as the banner does while it waits for the first load. The summary
    // is written beside a surviving system prompt and tools, so reads
    // stay high and the ratio gate would miss most of them.
    if (t.isPostCompact) {
      return {
        kind: "LOAD-compact",
        description: `LOAD - post-compact rebuild (${ago})`,
        ts: t.assistantTs,
      };
    }

    if (t.cacheCreation < t.cacheRead * CACHE_REBUILD_RATIO_DENOM) continue;
    const prior = turns[i + 1];
    if (prior !== undefined && t.userTs !== null) {
      const gapMs = t.userTs - prior.assistantTs;
      if (gapMs > CACHE_TTL_GAP_MS) {
        const gapMin = Math.round(gapMs / 60_000);
        return {
          kind: "MISS-TTL",
          description: `MISS - TTL expiration (~${gapMin} min gap, ${ago})`,
          ts: t.assistantTs,
        };
      }
    }
    if (t.toolResultBytes >= LARGE_TOOL_RESULT_BYTES) {
      const kb = Math.round(t.toolResultBytes / 1024);
      return {
        kind: "MISS-large-payload",
        description: `MISS - large tool payload (~${kb} KB tool result, ${ago})`,
        ts: t.assistantTs,
      };
    }
    // Not a TTL gap, a large payload, or a compact. What is left cannot
    // be told from the transcript: a tool schema change, a system
    // prompt that varied, or a cache reset inside Claude Code.
    return {
      kind: "MISS-unknown",
      description: `MISS - prefix rebuilt (${ago}). Not a TTL gap, large payload, or compact, so likely a tool schema or system-prompt change.`,
      ts: t.assistantTs,
    };
  }

  if (turns.length === 0) {
    return { kind: "HIT-clean", description: "No recent activity", ts: null };
  }
  return { kind: "HIT-clean", description: "Clean", ts: null };
}

/** The newest `limit` assistant turns of a tail, newest first, each
 * with the user entry that came before it. */
function collectRecentTurns(tail: string, limit: number): TurnRecord[] {
  const turns: TurnRecord[] = [];
  let pending: TurnRecord | null = null;

  for (const entry of jsonlEntriesNewestFirst(tail)) {
    if (turns.length >= limit) break;

    if (entry.type === "assistant") {
      // An assistant entry right after another has no user entry of its
      // own: a tool-result sequence. The earlier record stands as it is.
      if (pending !== null) {
        turns.push(pending);
        pending = null;
        if (turns.length >= limit) break;
      }
      const message = objectField(entry, "message");
      const usage = message && objectField(message, "usage");
      const ts = parseEntryTimestamp(entry);
      if (!usage || ts === null) continue;
      const counts = usageCounts(usage);
      pending = {
        assistantTs: ts,
        cacheCreation: counts.cacheCreation,
        cacheRead: counts.cacheRead,
        userTs: null,
        isPostCompact: false,
        toolResultBytes: 0,
      };
    } else if (entry.type === "user" && pending !== null) {
      pending.userTs = parseEntryTimestamp(entry);
      pending.isPostCompact = entry.isCompactSummary === true;
      pending.toolResultBytes = sumToolResultBytes(entry);
      turns.push(pending);
      pending = null;
    }
  }

  if (pending !== null && turns.length < limit) turns.push(pending);
  return turns;
}

function parseEntryTimestamp(entry: JsonlEntry): number | null {
  const tsRaw = entry.timestamp;
  if (typeof tsRaw !== "string") return null;
  const t = Date.parse(tsRaw);
  return Number.isNaN(t) ? null : t;
}

function sumToolResultBytes(entry: JsonlEntry): number {
  const content = objectField(entry, "message")?.content;
  if (!Array.isArray(content)) return 0;
  let bytes = 0;
  for (const part of content) {
    if (typeof part !== "object" || part === null) continue;
    const p = part as JsonlEntry;
    if (p.type !== "tool_result") continue;
    const c = p.content;
    if (typeof c === "string") bytes += c.length;
    else if (c !== undefined) bytes += JSON.stringify(c).length;
  }
  return bytes;
}

function describeTurnsAgo(n: number): string {
  if (n === 0) return "this turn";
  if (n === 1) return "1 turn ago";
  return `${n} turns ago`;
}
