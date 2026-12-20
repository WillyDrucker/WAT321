import {
  jsonlEntriesNewestFirst,
  objectField,
} from "../shared/sessionTokens/jsonlEntries";
import type { ClaudeTurnInfo } from "../shared/ui/sessionTokens/sessionTokenTypes";
import { parseMostRecentCacheEvent } from "./cacheEventParser";
import { usageCounts, type UsageCounts } from "./transcriptParsers";

/**
 * What the newest turn of a Claude transcript tail holds, for the
 * tooltip and the cache banner: its usage, whether it is thinking, and
 * whether a compact summary opened it.
 */

/** Assistant entries of the turn that are read. A thinking block
 * further back than this no longer counts as thinking now. */
const TURN_SCAN_ENTRIES = 20;

export function parseTurnInfo(tail: string): ClaudeTurnInfo {
  let usage: UsageCounts | null = null;
  let hasThinkingRecent = false;
  let lastCompactTimestamp: number | null = null;
  let scanned = 0;

  for (const entry of jsonlEntriesNewestFirst(tail)) {
    if (entry.type === "user") {
      // The user entry that opened the turn ends the walk. When it is a
      // compact summary its time is kept, so the turn's cache rebuild
      // reads as a LOAD the compact caused and not as a MISS.
      if (entry.isCompactSummary === true && typeof entry.timestamp === "string") {
        const ts = Date.parse(entry.timestamp);
        if (!Number.isNaN(ts)) lastCompactTimestamp = ts;
      }
      break;
    }
    if (entry.type !== "assistant") continue;
    const message = objectField(entry, "message");
    if (!message) continue;

    // The newest assistant entry with a usage block supplies it.
    if (usage === null) {
      const block = objectField(message, "usage");
      if (block) usage = usageCounts(block);
    }
    if (Array.isArray(message.content)) {
      hasThinkingRecent ||= message.content.some(
        (part) =>
          typeof part === "object" &&
          part !== null &&
          (part as { type?: unknown }).type === "thinking"
      );
    }
    if (++scanned >= TURN_SCAN_ENTRIES && usage !== null) break;
  }

  return {
    hasThinkingRecent,
    outputTokens: usage?.output ?? 0,
    totalInputTokens:
      usage === null ? 0 : usage.input + usage.cacheCreation + usage.cacheRead,
    cachedInputTokens: usage?.cacheRead ?? 0,
    cacheCreationTokens: usage?.cacheCreation ?? 0,
    lastCompactTimestamp,
    mostRecentCacheEvent: parseMostRecentCacheEvent(tail),
  };
}
