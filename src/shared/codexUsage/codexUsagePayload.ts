import type { CodexUsageResponse, RateLimitWindow } from "./codexUsageTypes";

/**
 * The one rule for a Codex usage payload wherever it is read: the API's
 * answer, the cache the windows share, or a saved snapshot. It needs a
 * plan, and a rate limit that is null or an object. A window slot that
 * lacks the numbers a bar draws reads as no window, so it shows as
 * unavailable and never as a bar at zero.
 */

function isFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

function parseWindow(value: unknown): RateLimitWindow | null {
  if (typeof value !== "object" || value === null) return null;
  const w = value as Record<string, unknown>;
  const usable =
    isFiniteNumber(w.used_percent) &&
    isFiniteNumber(w.limit_window_seconds) &&
    w.limit_window_seconds > 0 &&
    isFiniteNumber(w.reset_at);
  return usable ? (value as RateLimitWindow) : null;
}

/** The payload with each unreadable window slot set to null, or null
 * when it is not a payload at all. A readable payload keeps its fields
 * in their order, so it compares equal to the one it came from. */
export function parseCodexUsage(data: unknown): CodexUsageResponse | null {
  if (typeof data !== "object" || data === null) return null;
  const obj = data as Record<string, unknown>;
  if (typeof obj.plan_type !== "string") return null;
  const rateLimit = obj.rate_limit;
  if (rateLimit !== null && typeof rateLimit !== "object") return null;
  if (rateLimit === null) return obj as unknown as CodexUsageResponse;
  const slots = rateLimit as Record<string, unknown>;
  return {
    ...obj,
    rate_limit: {
      ...slots,
      primary_window: parseWindow(slots.primary_window),
      secondary_window: parseWindow(slots.secondary_window),
    },
  } as unknown as CodexUsageResponse;
}
