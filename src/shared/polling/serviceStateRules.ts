import type { ServiceState } from "../../engine/serviceTypes";
import { CACHE_FRESHNESS_ERROR_MS, CACHE_FRESHNESS_OK_MS } from "./pollingTimings";

/** True for a state worth writing to the shared cache. `loading` and
 * `not-connected` belong to one window and are never shared. */
export function isCacheableState<TData>(state: ServiceState<TData>): boolean {
  return (
    state.status === "ok" ||
    state.status === "rate-limited" ||
    state.status === "no-auth" ||
    state.status === "token-expired" ||
    state.status === "offline" ||
    state.status === "error"
  );
}

/** Equality over the fields that reach a widget or the shared cache,
 * so an identical state is not emitted twice. A refetch of the same
 * payload is a new state, since its fetch time reaches the tooltip. */
export function statesEqual<TData>(
  a: ServiceState<TData>,
  b: ServiceState<TData>
): boolean {
  if (a.status !== b.status) return false;
  if (a.status === "ok" && b.status === "ok") {
    return a.fetchedAt === b.fetchedAt && JSON.stringify(a.data) === JSON.stringify(b.data);
  }
  if (a.status === "rate-limited" && b.status === "rate-limited") {
    // Every field the tooltip shows or the skin depends on. A park
    // whose message or cold-start tag changed must not dedupe.
    return (
      a.rateLimitedAt === b.rateLimitedAt &&
      a.retryAfterMs === b.retryAfterMs &&
      a.serverMessage === b.serverMessage &&
      a.isColdStart === b.isColdStart
    );
  }
  return true;
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

/** A state read back from the shared cache, or null when it is not one
 * a service can hold: an unknown status, a field its branch needs
 * missing, or an ok payload the provider's rule refuses. An ok payload
 * comes back as that rule returns it. */
export function parseServiceState<TData>(
  value: unknown,
  parsePayload: (data: unknown) => TData | null
): ServiceState<TData> | null {
  if (typeof value !== "object" || value === null) return null;
  const s = value as Record<string, unknown>;
  switch (s.status) {
    case "loading":
    case "not-connected":
    case "no-auth":
      return { status: s.status };
    case "token-expired":
    case "offline":
    case "error":
      return typeof s.message === "string" ? { status: s.status, message: s.message } : null;
    case "rate-limited": {
      if (!isFiniteNumber(s.retryAfterMs) || !isFiniteNumber(s.rateLimitedAt)) return null;
      return {
        status: "rate-limited",
        retryAfterMs: s.retryAfterMs,
        rateLimitedAt: s.rateLimitedAt,
        ...(typeof s.serverMessage === "string" ? { serverMessage: s.serverMessage } : {}),
        ...(typeof s.isColdStart === "boolean" ? { isColdStart: s.isColdStart } : {}),
      };
    }
    case "ok": {
      if (!isFiniteNumber(s.fetchedAt)) return null;
      const data = parsePayload(s.data);
      return data === null ? null : { status: "ok", data, fetchedAt: s.fetchedAt };
    }
    default:
      return null;
  }
}

/** How long a cached state stays fresh. OK and rate-limited change
 * slowly and share the long window. Auth and error states can clear the
 * moment the user fixes them, so the short window lets one window's
 * recovery reach the others quickly. */
export function resolveStateFreshness<TData>(
  state: ServiceState<TData>
): number {
  switch (state.status) {
    case "no-auth":
    case "token-expired":
    case "offline":
    case "error":
      return CACHE_FRESHNESS_ERROR_MS;
    default:
      return CACHE_FRESHNESS_OK_MS;
  }
}
