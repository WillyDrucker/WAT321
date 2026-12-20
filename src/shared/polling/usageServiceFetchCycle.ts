import type { ServiceState } from "../../engine/serviceTypes";
import type { TransitionReason, TransitionStatus } from "../../engine/usageTransitionLog";
import type { CacheCoordinator } from "../cacheCoordinator";
import type { CountdownTicker } from "./countdownTicker";
import { parseRetryAfterMs } from "./errorClassification";
import { httpGetJson } from "./httpClient";
import { HttpError } from "./httpError";
import type { UsageServiceErrorState } from "./usageServiceErrorState";
import type { TransitionLogger, TransitionSnapshot } from "./usageServiceTransitionLogger";

/**
 * One refresh of a usage service. It adopts a fresh cache another
 * window wrote, waits out a rate-limit park, else claims the shared
 * fetch lock, else adopts whatever cache exists or retries shortly.
 * Holding the claim it fetches, parses, and publishes the ok state, and
 * a failure goes to `UsageServiceErrorState`. `UsageServiceBase` owns
 * the state and the timers.
 */

/** Retry cadence when the claim is held elsewhere and no cache exists
 * to adopt, so a fresh window is not stuck on `loading` for a whole
 * poll interval. */
const NO_CACHE_RETRY_MS = 10_000;

interface FetchCycleDeps<TResponse> {
  endpointUrl: string;
  coordinator: CacheCoordinator<ServiceState<TResponse>>;
  countdown: CountdownTicker;
  errorState: UsageServiceErrorState;
  transitionLogger: TransitionLogger;
  getState(): ServiceState<TResponse>;
  /** The base class's own `setState`. */
  setState(state: ServiceState<TResponse>, reason: TransitionReason, cacheAgeMs?: number): void;
  buildSnapshot(): TransitionSnapshot;
  /** Retries the refresh on a timer that dispose clears. */
  scheduleRetry(ms: number): void;
  getAuthHeaders(): Record<string, string> | null;
  parseResponse(data: unknown): TResponse | null;
}

export class UsageFetchCycle<TResponse> {
  private abortController: AbortController | null = null;
  private inFlight = false;
  /** When a request last went out. Cache adoption never moves it, so
   * the recovery watchdog measures real attempts. It starts at now, so
   * the watchdog does not fire at boot. */
  private lastFetchAttemptMs = Date.now();

  constructor(private readonly deps: FetchCycleDeps<TResponse>) {}

  isInFlight(): boolean {
    return this.inFlight;
  }

  getLastFetchAttemptMs(): number {
    return this.lastFetchAttemptMs;
  }

  abort(): void {
    this.abortController?.abort();
  }

  /** `force` skips adopting a fresh cache, for the recovery watchdog,
   * and still honours the claim and a park's deadline. */
  async run(force: boolean): Promise<void> {
    if (this.inFlight) return;
    const d = this.deps;
    if (!force && this.tryAdoptFreshCache()) return;
    if (this.isParked()) return;
    if (!this.tryClaimOrFallback()) return;

    const headers = d.getAuthHeaders();
    if (!headers) {
      const ns: ServiceState<TResponse> = { status: "no-auth" };
      if (d.getState().status !== "no-auth") d.setState(ns, "auth-missing");
      d.coordinator.writeCache(ns);
      d.coordinator.releaseClaim();
      return;
    }

    this.inFlight = true;
    this.lastFetchAttemptMs = Date.now();
    d.transitionLogger.recordHeartbeat({
      status: d.getState().status as TransitionStatus,
      reason: "fetch-attempted",
      snapshot: d.buildSnapshot(),
    });
    const request = new AbortController();
    this.abortController = request;
    try {
      const raw = await this.fetchJson(headers, request);
      // A service disposed while its request was out publishes nothing,
      // neither to its widgets nor to the other windows.
      if (request.signal.aborted) return;
      const usage = d.parseResponse(raw);
      if (usage === null) {
        d.setState(
          { status: "error", message: "Unexpected API response format" },
          "fetch-other-error"
        );
        return;
      }
      const okState: ServiceState<TResponse> = {
        status: "ok",
        data: usage,
        fetchedAt: Date.now(),
      };
      d.setState(okState, "fetch-ok");
      d.coordinator.writeCache(okState);
      d.countdown.stop();
      d.errorState.recordSuccess();
    } catch (error: unknown) {
      if (!request.signal.aborted) d.errorState.handleFetchError(error);
    } finally {
      this.inFlight = false;
      d.coordinator.releaseClaim();
    }
  }

  /** True inside a real rate-limit park, before the server's wait has
   * run out, whoever's cache the park came from. A cold-start park is a
   * kickstart's to end, and a kickstart wake leaves the park first. */
  private isParked(): boolean {
    const state = this.deps.getState();
    return (
      state.status === "rate-limited" &&
      state.isColdStart !== true &&
      Date.now() < state.rateLimitedAt + state.retryAfterMs
    );
  }

  /** True when a fresh cache was adopted and no fetch is needed. */
  private tryAdoptFreshCache(): boolean {
    const d = this.deps;
    const cache = d.coordinator.readCache();
    if (!cache || !d.coordinator.isFresh(cache)) return false;
    d.setState(cache.state, "cache-adopted", Date.now() - cache.timestamp);
    if (cache.state.status === "rate-limited") {
      d.countdown.start();
    } else {
      d.countdown.stop();
    }
    return true;
  }

  /** True when the claim was taken and the caller may fetch. When
   * another window holds it, its cache is adopted, or a retry is
   * scheduled if there is none yet. */
  private tryClaimOrFallback(): boolean {
    const d = this.deps;
    if (d.coordinator.tryClaim()) return true;
    const fallbackCache = d.coordinator.readCache();
    if (fallbackCache) {
      d.setState(fallbackCache.state, "cache-adopted", Date.now() - fallbackCache.timestamp);
    } else {
      d.scheduleRetry(NO_CACHE_RETRY_MS);
    }
    return false;
  }

  private fetchJson(headers: Record<string, string>, abortController: AbortController): Promise<unknown> {
    return httpGetJson<unknown>({
      url: this.deps.endpointUrl,
      headers,
      abortController,
      onNon200: (statusCode, body, responseHeaders) => {
        const ra = responseHeaders["retry-after"];
        const raValue = Array.isArray(ra) ? ra[0] : ra;
        return new HttpError(statusCode, body, parseRetryAfterMs(raValue));
      },
    });
  }
}
