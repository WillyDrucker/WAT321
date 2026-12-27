import { errorText } from "../../engine/errorText";
import { objectIn, parseJsonObject, textIn } from "../../engine/json";
import type { ServiceState } from "../../engine/serviceTypes";
import type { TransitionReason } from "../../engine/usageTransitionLog";
import { HttpError } from "./httpClient";
import type { KickstartGate } from "./kickstartGate";
import {
  FAILURES_UNTIL_SHOWN,
  IDLE_RATE_LIMITS_UNTIL_SHOWN,
  NETWORK_FAILURES_UNTIL_SHOWN,
  NETWORK_RETRY_MS,
  RATE_LIMIT_BACKOFF_MS,
} from "./pollingTimings";
import type { TransitionLogger } from "./transitionLogger";

/** No network, a name that can't be looked up, or a connection that broke off. It goes by the code, since the
 * words can be as few as "aborted", or none at all. */
const NETWORK_FAILURES = ["ENOTFOUND", "EAI_AGAIN", "ENETUNREACH", "EHOSTUNREACH", "ETIMEDOUT", "ECONNREFUSED", "ECONNRESET", "EPIPE"];

interface FetchFailuresDeps {
  getState: () => ServiceState<unknown>;
  /** Shows a state, and shares it with the other windows. */
  publish: (state: ServiceState<never>, reason: TransitionReason) => void;
  showRetry: () => void;
  /** Asks again after this long, whenever the next poll comes. */
  retryAfter: (ms: number) => void;
  kickstart: KickstartGate;
  log: TransitionLogger;
}

/** Decides what a failed request means: whether it shows, and when to ask again. */
export class FetchFailures {
  /** In a row, without the rate limits. */
  private failures = 0;
  /** Rate limits in a row that didn't replace the numbers on show. FRICTION: Anthropic answers with a 429 when
   * an account was idle for a while, mostly as a new session begins. The numbers from before are still right. */
  private idleRateLimits = 0;

  constructor(private readonly deps: FetchFailuresDeps) {}

  getIdleRateLimits(): number {
    return this.idleRateLimits;
  }

  onSuccess(): void {
    this.failures = this.idleRateLimits = 0;
    this.deps.kickstart.reset();
  }

  onFailure(error: unknown): void {
    const status = error instanceof HttpError ? error.statusCode : null;
    if (error instanceof HttpError && status === 429) return this.onRateLimit(error);
    const message = errorText(error);
    const isNetwork = error instanceof Error && NETWORK_FAILURES.includes(String((error as NodeJS.ErrnoException).code));
    if (isNetwork) this.deps.retryAfter(NETWORK_RETRY_MS);

    this.failures++;
    const current = this.deps.getState().status;
    const isEarly = this.failures < (isNetwork ? NETWORK_FAILURES_UNTIL_SHOWN : FAILURES_UNTIL_SHOWN);
    if (isEarly && (current === "ok" || current === "loading")) return;
    if (status === 401 || status === 403) {
      this.deps.publish({ status: "token-expired", message: `Authentication failed (${status})` }, "fetch-auth-error");
    } else if (isNetwork) {
      this.deps.publish({ status: "offline", message }, "fetch-network-error");
    } else {
      this.deps.publish({ status: "error", message }, "fetch-other-error");
    }
  }

  private onRateLimit(error: HttpError): void {
    const { kickstart, log } = this.deps;
    this.failures = 0;
    if (kickstart.mayTryAgain()) return this.deps.showRetry();

    const isColdStart = kickstart.isIdle();
    const current = this.deps.getState();
    const serverMessage = messageOf(error);
    if (isColdStart && current.status === "ok" && this.idleRateLimits < IDLE_RATE_LIMITS_UNTIL_SHOWN) {
      this.idleRateLimits++;
      log.log(current, current, "fetch-429-absorbed", { serverMessage });
      return;
    }

    const retryAfterMs = Math.min(error.retryAfterMs ?? RATE_LIMIT_BACKOFF_MS, RATE_LIMIT_BACKOFF_MS);
    this.deps.publish(
      { status: "rate-limited", retryAfterMs, rateLimitedAt: Date.now(), serverMessage, isColdStart },
      "fetch-429-parked"
    );
    // A second later, since a timer can fire a moment early.
    this.deps.retryAfter(retryAfterMs + 1_000);
  }
}

/** The server's own words. What isn't JSON is a page for a browser, and nobody can read that here. */
function messageOf({ statusCode, body }: HttpError): string {
  const answer = parseJsonObject(body);
  const said = textIn(objectIn(answer, "error"), "message") ?? textIn(answer, "message") ?? textIn(answer, "detail");
  return `HTTP ${statusCode}${said === null ? " Too Many Requests (possible API outage)" : `: ${said}`}`;
}
