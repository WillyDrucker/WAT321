import type { ClaudeTurnInfo, SessionTokenRenderData } from "./sessionTokenTypes";

/**
 * The cache banner of a session-token widget: the per-session
 * watermarks that decide when a LOAD or a MISS fires, and the two
 * seconds it flashes. Claude fires a red MISS on a cache rebuild nobody
 * asked for, and a yellow LOAD on the rebuild after a compact or on a
 * new session's first turn. Codex reports no cache tokens, so a compact
 * marker fires LOAD and nothing fires MISS.
 */

/** What counts as a cache rebuild. Strict: a creation of at least the
 * minimum that is also at least twice the cache read, so a pasted blob
 * does not fire. After a compact only the minimum applies, because the
 * surviving prompt keeps reads high. Constraint: tuned against 25k
 * sampled turns, so audit for false fires again before loosening. The
 * cache-event parser classifies with the same two numbers. */
export const CACHE_REBUILD_CREATION_MIN = 5_000;
export const CACHE_REBUILD_RATIO_DENOM = 2;

/** The flash: two seconds in which the text holds and its bullets
 * blink every half second. Constraint: both frames are emoji, because
 * mixing emoji with ASCII or codicons changes the cell width and
 * shifts the text on every blink. */
const CACHE_BANNER_FLASH_MS = 2000;
const CACHE_BANNER_FRAME_MS = 500;
const CACHE_LOAD_BANNER_ON = "🟡LOAD🟡";
const CACHE_LOAD_BANNER_OFF = "⚫LOAD⚫";
const CACHE_MISS_BANNER_ON = "🔴MISS🔴";
const CACHE_MISS_BANNER_OFF = "⚫MISS⚫";

interface CacheBannerLatch {
  /** Folds in the latest render data. Reports whether the session
   * changed since the call before. */
  observe(data: SessionTokenRenderData): { sessionChanged: boolean };
  /** The banner to show now, or null outside a flash. */
  bannerAt(now: number): string | null;
}

/** One turn's usage as a string, to tell a new turn from a repeat. */
function usageSignature(info: ClaudeTurnInfo): string {
  return `${info.outputTokens}:${info.totalInputTokens}:${info.cachedInputTokens}:${info.cacheCreationTokens}`;
}

/** The frame of a flash that began at `startedAt`: true for the
 * colored frame, false for the dark one, null once it is over. */
function flashFrame(startedAt: number | null, now: number): boolean | null {
  if (startedAt === null) return null;
  const elapsed = now - startedAt;
  if (elapsed >= CACHE_BANNER_FLASH_MS) return null;
  return Math.floor(elapsed / CACHE_BANNER_FRAME_MS) % 2 === 0;
}

export function createCacheBannerLatch(): CacheBannerLatch {
  /** The usage of the last turn judged, so overlapping polls of one
   * turn fire once. */
  let lastUsageSignature: string | null = null;
  let cacheLoadFlashStartedAt: number | null = null;
  let cacheMissFlashStartedAt: number | null = null;
  let lastSeenSessionId: string | null = null;
  /** The newest compact reacted to. On a session change it is adopted
   * and not fired, so an old compact in the tail does not flash. */
  let lastSeenCompactTimestamp: number | null = null;
  /** True while the next qualifying turn is an expected rebuild: after
   * a compact, or on a session with no usage yet. Any later rebuild in
   * the same stretch is a MISS. */
  let awaitingFirstLoad = false;

  function observe(data: SessionTokenRenderData): { sessionChanged: boolean } {
    const info = data.claudeTurnInfo;
    const sessionChanged = data.sessionId !== lastSeenSessionId;

    if (sessionChanged) {
      lastSeenSessionId = data.sessionId;
      lastSeenCompactTimestamp = data.lastCompactTimestamp;
      // A flash belongs to the session that fired it.
      cacheLoadFlashStartedAt = null;
      cacheMissFlashStartedAt = null;
      const hasUsage =
        info !== undefined &&
        (info.totalInputTokens > 0 || info.cacheCreationTokens > 0 || info.cachedInputTokens > 0);
      lastUsageSignature = info !== undefined && hasUsage ? usageSignature(info) : null;
      // A Claude session with no usage yet builds its cache on its
      // first turn. Codex arms only on a compact.
      awaitingFirstLoad = info !== undefined && !hasUsage;
    }

    // A null watermark still lets a session's first compact be seen.
    const compactTs = data.lastCompactTimestamp;
    const newCompactObserved =
      compactTs !== null &&
      (lastSeenCompactTimestamp === null || compactTs > lastSeenCompactTimestamp);
    if (newCompactObserved) {
      lastSeenCompactTimestamp = compactTs;
      awaitingFirstLoad = true;
    }

    if (info === undefined) {
      // Codex: the compact marker is the whole signal.
      if (newCompactObserved) {
        cacheLoadFlashStartedAt = Date.now();
        awaitingFirstLoad = false;
      }
      return { sessionChanged };
    }

    const signature = usageSignature(info);
    if (signature === lastUsageSignature) return { sessionChanged };
    lastUsageSignature = signature;

    const created = info.cacheCreationTokens;
    if (created < CACHE_REBUILD_CREATION_MIN) return { sessionChanged };
    const strict = created >= info.cachedInputTokens * CACHE_REBUILD_RATIO_DENOM;
    if (!strict && !awaitingFirstLoad) return { sessionChanged };

    if (awaitingFirstLoad) {
      cacheLoadFlashStartedAt = Date.now();
      awaitingFirstLoad = false;
    } else {
      cacheMissFlashStartedAt = Date.now();
    }
    return { sessionChanged };
  }

  function bannerAt(now: number): string | null {
    const load = flashFrame(cacheLoadFlashStartedAt, now);
    if (load !== null) return load ? CACHE_LOAD_BANNER_ON : CACHE_LOAD_BANNER_OFF;
    const miss = flashFrame(cacheMissFlashStartedAt, now);
    if (miss !== null) return miss ? CACHE_MISS_BANNER_ON : CACHE_MISS_BANNER_OFF;
    return null;
  }

  return { observe, bannerAt };
}
