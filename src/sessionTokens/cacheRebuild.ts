import type { UsageCounts } from "./sessionTokenState";

/** When a prompt cache counts as filled anew: a good many tokens went in, and twice as many as came out. So
 * a long paste doesn't. FRICTION: both numbers come from 25,000 real answers, so check for false alarms
 * before they change. */
export const REBUILD_MIN_TOKENS = 5_000;
const REBUILD_RATIO = 2;

export function isCacheRebuild({ cacheCreation, cacheRead }: UsageCounts): boolean {
  return cacheCreation >= REBUILD_MIN_TOKENS && cacheCreation >= cacheRead * REBUILD_RATIO;
}
