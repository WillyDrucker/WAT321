import type { ServiceState } from "../../engine/serviceTypes";
import type { CacheCoordinator } from "../cacheCoordinator";
import { FETCH_COOLDOWN_MS, STARTUP_JITTER_MS } from "./pollingTimings";
import { resolveStateFreshness } from "./serviceStateRules";

const MIN_STARTUP_DELAY_MS = 5_000;

/**
 * How long a usage service waits before its first refresh. A fresh
 * cache is waited out against that state's own freshness window, so a
 * short-lived state such as `no-auth` is rechecked soon. Otherwise the
 * fetch cooldown applies. Random jitter keeps two windows that start
 * together from fetching together.
 */
export function computeStartupDelay<TData>(
  coordinator: CacheCoordinator<ServiceState<TData>>
): number {
  const cache = coordinator.readCache();
  let base: number;

  if (cache && coordinator.isFresh(cache)) {
    const elapsed = Date.now() - cache.timestamp;
    const stateFreshness = resolveStateFreshness(cache.state);
    base = Math.max(MIN_STARTUP_DELAY_MS, stateFreshness - elapsed);
  } else {
    const lastFetchTime = cache?.timestamp ?? 0;
    const elapsed = Date.now() - lastFetchTime;
    base = Math.max(MIN_STARTUP_DELAY_MS, FETCH_COOLDOWN_MS - elapsed);
  }

  const jitter = Math.floor(Math.random() * STARTUP_JITTER_MS);
  return base + jitter;
}
