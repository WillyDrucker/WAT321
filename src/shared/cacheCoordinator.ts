import { mkdirSync, readFileSync } from "node:fs";
import { dirname } from "node:path";
import { writeFileAtomic } from "../engine/fs/atomicWrite";
import { releaseClaim, tryAcquireClaim } from "../engine/fs/claimFile";

/**
 * Shares one provider's API state between VS Code windows. Every window
 * reads the same cache file, and only the window holding the claim
 * calls the API and writes it. A claim whose window exited, or that is
 * past its TTL, can be taken over, and each window throttles its own
 * reads of the cache.
 */

/** How long one window serves its own last read before reading the
 * cache file again. */
const READ_THROTTLE_MS = 15_000;

interface CacheEntry<TState> {
  timestamp: number;
  state: TState;
}

export class CacheCoordinator<TState> {
  private cachedRead: CacheEntry<TState> | null = null;
  private lastReadAt = 0;

  /** `stateFreshnessMs` gives a state its own freshness window, so an
   * error state can age out sooner than an ok one. A result of zero or
   * less means `freshnessMs`. `parseState` is the caller's rule for a
   * state read back, which returns null for one it cannot hold. */
  constructor(
    private readonly cachePath: string,
    private readonly claimPath: string,
    private readonly freshnessMs: number,
    private readonly claimTtlMs: number,
    private readonly stateFreshnessMs: (state: TState) => number,
    private readonly parseState: (value: unknown) => TState | null
  ) {}

  /** The cache entry, read from disk at most once per throttle window. */
  readCache(): CacheEntry<TState> | null {
    const now = Date.now();
    if (this.cachedRead !== null && now - this.lastReadAt < READ_THROTTLE_MS) {
      return this.cachedRead;
    }
    this.lastReadAt = now;
    this.cachedRead = this.readFromDisk(now);
    return this.cachedRead;
  }

  /** The cache entry straight from disk, past the throttle. */
  readCacheFresh(): CacheEntry<TState> | null {
    this.lastReadAt = 0;
    return this.readCache();
  }

  /** The entry on disk, or null when the file is missing or is not one:
   * no finite timestamp, a timestamp from the future (clock skew), or a
   * state the caller's rule refuses. A null read clears the remembered
   * entry. */
  private readFromDisk(now: number): CacheEntry<TState> | null {
    try {
      const parsed = JSON.parse(readFileSync(this.cachePath, "utf8"));
      const timestamp: unknown = parsed?.timestamp;
      if (typeof timestamp !== "number" || !Number.isFinite(timestamp) || timestamp > now) {
        return null;
      }
      const state = this.parseState(parsed.state);
      return state === null ? null : { timestamp, state };
    } catch {
      return null;
    }
  }

  isFresh(cache: CacheEntry<TState> | null): boolean {
    if (!cache) return false;
    const resolved = this.stateFreshnessMs(cache.state);
    const window = resolved > 0 ? resolved : this.freshnessMs;
    return Date.now() - cache.timestamp < window;
  }

  /** Writes the state for every window to read. Atomic, so no window
   * reads torn JSON. Best-effort. */
  writeCache(state: TState): void {
    try {
      mkdirSync(dirname(this.cachePath), { recursive: true });
    } catch {
      return;
    }
    writeFileAtomic(this.cachePath, JSON.stringify({ timestamp: Date.now(), state }));
    // This window's next read comes from disk, not from its own memory.
    this.lastReadAt = 0;
  }

  /** Tries to claim the refresh slot. True when this window now holds it. */
  tryClaim(): boolean {
    return tryAcquireClaim(this.claimPath, this.claimTtlMs);
  }

  releaseClaim(): void {
    releaseClaim(this.claimPath);
  }
}
