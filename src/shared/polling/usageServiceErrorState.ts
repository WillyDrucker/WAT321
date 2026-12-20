import type { ServiceState } from "../../engine/serviceTypes";
import {
  AUTH_ERROR_CODES,
  COLD_START_ABSORPTION_THRESHOLD,
  ERROR_ABSORPTION_THRESHOLD,
  NETWORK_ERROR_ABSORPTION_THRESHOLD,
  NETWORK_ERROR_RETRY_MS,
  POLL_INTERVAL_MS,
  RATE_LIMIT_BACKOFF_MS,
} from "./pollingTimings";
import {
  extractServerMessage,
  isNetworkError,
} from "./errorClassification";
import { HttpError } from "./httpError";
import { isCacheableState } from "./serviceStateRules";
import type { KickstartGate } from "./kickstartGate";
import type {
  TransitionLogger,
  TransitionSnapshot,
} from "./usageServiceTransitionLogger";
import type { TransitionReason } from "../../engine/usageTransitionLog";

/**
 * The error side of `UsageServiceBase`: the consecutive counters for
 * rate limits, errors, and cold-start absorbs, and the decision for
 * each failed fetch. A good fetch calls `recordSuccess()`, which clears
 * every counter and the kickstart escalation together.
 */

interface ErrorStateDeps {
  getCurrentState(): ServiceState<unknown>;
  /** The base class's own `setState`. */
  setState(state: ServiceState<unknown>, reason: TransitionReason): void;
  /** Replaces the poll cadence and restarts the timer on it. */
  setPollInterval(ms: number): void;
  /** Shares a state with the other windows. */
  writeCache(state: ServiceState<unknown>): void;
  startCountdown(): void;
  kickstart: KickstartGate;
  transitionLogger: TransitionLogger;
  buildSnapshot(): TransitionSnapshot;
}

export class UsageServiceErrorState {
  private consecutiveRateLimits = 0;
  private consecutiveErrors = 0;
  /** Cold-start 429s absorbed while good numbers are on display. The
   * usage endpoint answers 429 to a poll after a short idle gap, most
   * visibly at the 5-hour window rollover, and the numbers from a minute
   * ago are still the best thing to show. A cold start that persists
   * falls through to the park. */
  private consecutiveColdStartAbsorbs = 0;

  constructor(private readonly deps: ErrorStateDeps) {}

  getColdStartAbsorbs(): number {
    return this.consecutiveColdStartAbsorbs;
  }

  recordSuccess(): void {
    if (this.consecutiveRateLimits > 0) {
      this.deps.setPollInterval(POLL_INTERVAL_MS);
    }
    this.consecutiveRateLimits = 0;
    this.consecutiveErrors = 0;
    this.consecutiveColdStartAbsorbs = 0;
    this.deps.kickstart.reset();
  }

  handleFetchError(error: unknown): void {
    const message = error instanceof Error ? error.message : String(error);
    const statusCode = error instanceof HttpError ? error.statusCode : null;

    if (statusCode === 429) {
      this.handle429(error);
      return;
    }

    this.consecutiveErrors++;
    // Network errors absorb fewer attempts, at the shorter retry
    // cadence, so the spinner gives way to the offline skin in seconds.
    // HTTP errors absorb more, since they often clear by the next poll.
    const isNetworkLevelError = statusCode === null && isNetworkError(message);
    const threshold = isNetworkLevelError
      ? NETWORK_ERROR_ABSORPTION_THRESHOLD
      : ERROR_ABSORPTION_THRESHOLD;
    if (this.consecutiveErrors < threshold) {
      const status = this.deps.getCurrentState().status;
      if (status === "ok" || status === "loading") {
        if (isNetworkLevelError) {
          this.deps.setPollInterval(NETWORK_ERROR_RETRY_MS);
        }
        return;
      }
    }

    let newState: ServiceState<unknown>;
    let reason: TransitionReason;
    if (statusCode && AUTH_ERROR_CODES.has(statusCode)) {
      newState = {
        status: "token-expired",
        message: `Authentication failed (${statusCode})`,
      };
      reason = "fetch-auth-error";
    } else if (isNetworkError(message)) {
      newState = { status: "offline", message };
      reason = "fetch-network-error";
    } else {
      newState = { status: "error", message };
      reason = "fetch-other-error";
    }
    this.deps.setState(newState, reason);
    if (isCacheableState(newState)) this.deps.writeCache(newState);
  }

  private handle429(error: unknown): void {
    this.consecutiveRateLimits++;
    this.consecutiveErrors = 0;

    if (this.deps.kickstart.consumeStrike()) {
      this.deps.setPollInterval(POLL_INTERVAL_MS);
      this.deps.setState({ status: "loading" }, "fetch-429-strike-retry");
      return;
    }

    // Cold-start absorption: a 429 that lands on good numbers while the
    // user is idle keeps those numbers up for a while before parking.
    const now = Date.now();
    const isColdStart = this.deps.kickstart.isIdleAt(now);
    if (
      this.deps.getCurrentState().status === "ok" &&
      isColdStart &&
      this.consecutiveColdStartAbsorbs < COLD_START_ABSORPTION_THRESHOLD
    ) {
      this.consecutiveColdStartAbsorbs++;
      // The state is untouched, and the cadence stays normal so a
      // kickstart lands quickly.
      this.deps.setPollInterval(POLL_INTERVAL_MS);
      this.deps.transitionLogger.recordAbsorbedRateLimit({
        serverMessage: extractServerMessage(error),
        snapshot: this.deps.buildSnapshot(),
      });
      return;
    }

    const rawRetryAfterMs =
      error instanceof HttpError && error.retryAfterMs
        ? error.retryAfterMs
        : RATE_LIMIT_BACKOFF_MS;
    const retryAfterMs = Math.min(rawRetryAfterMs, RATE_LIMIT_BACKOFF_MS);
    // A cold-start 429 clears as soon as the user sends a prompt, so its
    // retry-after is not a real throttle and the cadence stays normal.
    // Each real 429's retry-after is the server's latest ask, and the
    // cadence follows it. The fetch cycle also holds every request back
    // until the park's own deadline.
    if (!isColdStart) {
      this.deps.setPollInterval(retryAfterMs);
    }
    const newState: ServiceState<unknown> = {
      status: "rate-limited",
      retryAfterMs,
      rateLimitedAt: now,
      serverMessage: extractServerMessage(error),
      isColdStart,
    };
    this.deps.setState(newState, "fetch-429-parked");
    this.deps.writeCache(newState);
    this.deps.startCountdown();
  }
}
