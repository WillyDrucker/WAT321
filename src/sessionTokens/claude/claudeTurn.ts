import { jsonLinesNewestFirst, objectIn } from "../../engine/json";
import type { ClaudeTurn, UsageCounts } from "../sessionTokenState";
import { describeLastCacheEvent } from "./cacheEvent";
import { partsOf, usageIn } from "./transcriptParsers";

/** What Claude thought further back than this many lines is over. */
const NEWEST_LINES = 20;

/** Reads what the tooltip and the cache banner show of the newest turn. `loadId` is what `findLoad` found. */
export function readClaudeTurnFacts(tail: string, loadId: string | null): ClaudeTurn {
  let usage: UsageCounts | null = null;
  let isThinking = false;
  let lines = 0;
  for (const line of jsonLinesNewestFirst(tail)) {
    // Here the turn began.
    if (line.type === "user") break;
    if (line.type !== "assistant") continue;
    usage ??= usageIn(line);
    isThinking ||= partsOf(objectIn(line, "message")?.content, "thinking").length > 0;
    if (++lines >= NEWEST_LINES && usage !== null) break;
  }
  return { usage, isThinking, cacheEvent: describeLastCacheEvent(tail, loadId) };
}
