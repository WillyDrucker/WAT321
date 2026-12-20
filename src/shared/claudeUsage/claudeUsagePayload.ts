import type { UsageResponse } from "./claudeUsageTypes";

/**
 * The one rule for a Claude usage payload wherever it is read: the
 * API's answer, the cache the windows share, or a saved snapshot. Each
 * window is absent, null, or a finite utilization with its reset time.
 */

function isWindow(value: unknown): boolean {
  if (typeof value !== "object" || value === null) return false;
  const w = value as Record<string, unknown>;
  return (
    typeof w.utilization === "number" &&
    Number.isFinite(w.utilization) &&
    typeof w.resets_at === "string"
  );
}

/** The payload, or null when it is not one. */
export function parseClaudeUsage(data: unknown): UsageResponse | null {
  if (typeof data !== "object" || data === null) return null;
  const obj = data as Record<string, unknown>;
  for (const key of ["five_hour", "seven_day"]) {
    const value = obj[key];
    if (value !== null && value !== undefined && !isWindow(value)) return null;
  }
  return obj as unknown as UsageResponse;
}
