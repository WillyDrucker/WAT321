import { isJsonObject, numberIn, textIn } from "../../engine/json";
import type { ServiceState } from "../../engine/serviceTypes";
import { SHARED_ANSWER_MS, SHARED_FAILURE_MS } from "./pollingTimings";

/** True while the wait runs that the provider asked for. One for a cold start isn't meant: the user's next
 * prompt ends it. */
export function isRunningPark(state: ServiceState<unknown>): boolean {
  return state.status === "rate-limited" && !state.isColdStart && Date.now() < state.rateLimitedAt + state.retryAfterMs;
}

/** How long a state counts for all windows. FRICTION: a rate limit counts as long as an answer, also when it
 * names a shorter wait. Mostly that's a second at the most, and we'd ask a busy server without end. */
export function sharedForMs({ status }: ServiceState<unknown>): number {
  return status === "ok" || status === "rate-limited" ? SHARED_ANSWER_MS : SHARED_FAILURE_MS;
}

/** A state from the file that windows share, or null for one that can't be used. Another version can have
 * written it. */
export function parseServiceState<TData>(
  value: unknown,
  parsePayload: (data: unknown) => TData | null
): ServiceState<TData> | null {
  if (!isJsonObject(value)) return null;
  switch (value.status) {
    case "loading":
    case "not-connected":
    case "no-auth":
      return { status: value.status };
    case "token-expired":
    case "offline":
    case "error":
      return typeof value.message === "string" ? { status: value.status, message: value.message } : null;
    case "rate-limited": {
      const retryAfterMs = numberIn(value, "retryAfterMs");
      const rateLimitedAt = numberIn(value, "rateLimitedAt");
      if (retryAfterMs === null || rateLimitedAt === null) return null;
      const serverMessage = textIn(value, "serverMessage") ?? undefined;
      return { status: "rate-limited", retryAfterMs, rateLimitedAt, serverMessage, isColdStart: value.isColdStart === true };
    }
    case "ok": {
      const fetchedAt = numberIn(value, "fetchedAt");
      const data = parsePayload(value.data);
      return fetchedAt === null || data === null ? null : { status: "ok", data, fetchedAt };
    }
    default:
      return null;
  }
}
