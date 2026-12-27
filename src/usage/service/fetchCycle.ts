import type { ServiceState } from "../../engine/serviceTypes";
import type { TransitionReason } from "../../engine/usageTransitionLog";
import type { FetchFailures } from "./fetchFailures";
import { httpGetJson } from "./httpClient";
import { isRunningPark } from "./serviceStateRules";
import { isFresh, type SharedState, type SharedUsage } from "./sharedUsage";
import type { TransitionLogger } from "./transitionLogger";

/** Another window is asking the provider. Its answer is there by then. */
const OTHER_WINDOW_RETRY_MS = 10_000;

interface FetchCycleDeps<TData> {
  endpointUrl: string;
  shared: SharedUsage<TData>;
  failures: FetchFailures;
  log: TransitionLogger;
  getState: () => ServiceState<TData>;
  setState: (state: ServiceState<TData>, reason: TransitionReason, cacheAgeMs?: number) => void;
  /** True after the user's work ended a wait early. */
  isWaking: () => boolean;
  retryAfter: (ms: number) => void;
  /** Null when nobody is signed in. */
  authHeaders: () => Record<string, string> | null;
  parsePayload: (data: unknown) => TData | null;
}

/**
 * One round of a usage service. It takes over what another window asked just now, waits while the provider
 * wants it to, and otherwise asks and shares the answer.
 */
export class FetchCycle<TData> {
  private request: AbortController | null = null;
  /** When a request last went out. It starts at now, so a window that opens isn't taken for a stuck one. */
  private askedAt = Date.now();

  constructor(private readonly deps: FetchCycleDeps<TData>) {}

  isInFlight(): boolean {
    return this.request !== null;
  }

  getLastFetchAttemptMs(): number {
    return this.askedAt;
  }

  abort(): void {
    this.request?.abort();
  }

  /** `force` asks the provider even when another window just did. */
  async run(force: boolean): Promise<void> {
    if (this.isInFlight()) return;
    const { shared, failures, log, getState, setState, retryAfter, authHeaders, parsePayload, endpointUrl } = this.deps;
    const known = shared.read();
    if (!force && known !== null && isFresh(known)) return this.adopt(known);
    if (this.isParked()) return;
    if (!shared.tryClaim()) return retryAfter(OTHER_WINDOW_RETRY_MS);

    const headers = authHeaders();
    if (headers === null) {
      setState({ status: "no-auth" }, "auth-missing");
      shared.write({ status: "no-auth" });
      shared.releaseClaim();
      return;
    }

    this.askedAt = Date.now();
    log.log(getState(), getState(), "fetch-attempted");
    const request = (this.request = new AbortController());
    try {
      const data = parsePayload(await httpGetJson({ url: endpointUrl, headers, signal: request.signal }));
      // A window that closed meanwhile tells nobody.
      if (request.signal.aborted) return;
      if (data === null) {
        setState({ status: "error", message: "Unexpected API response format" }, "fetch-other-error");
        return;
      }
      const answer: ServiceState<TData> = { status: "ok", data, fetchedAt: Date.now() };
      setState(answer, "fetch-ok");
      shared.write(answer);
      failures.onSuccess();
    } catch (error: unknown) {
      if (!request.signal.aborted) failures.onFailure(error);
    } finally {
      this.request = null;
      shared.releaseClaim();
    }
  }

  /** True while the provider wants everybody to wait, whichever window it told. That note counts however old
   * it is. */
  private isParked(): boolean {
    if (isRunningPark(this.deps.getState())) return true;
    if (this.deps.isWaking()) return false;
    const known = this.deps.shared.readAgain();
    if (known === null || !isRunningPark(known.state)) return false;
    this.adopt(known);
    return true;
  }

  private adopt({ state, timestamp }: SharedState<TData>): void {
    this.deps.setState(state, "cache-adopted", Date.now() - timestamp);
  }
}
