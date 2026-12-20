import { formatFiveHourReset, formatWeeklyReset } from "../ui/resetFormatters";
import type { CodexUsageResponse, RateLimitWindow } from "./codexUsageTypes";

/**
 * Decides which Codex rate-limit window feeds which usage widget, by
 * each window's own declared length and never by the slot it arrived
 * in. Constraint: the API can publish a single 7-day window in
 * `primary_window`, and mapping by slot would format it as a 5-hour
 * reset while the weekly bar drew a window that does not exist.
 * Stateless: every poll derives the layout from the payload in hand.
 */

/** The line between a short (5-hour-class) and a long (weekly-class)
 * window. Codex ships 18000 (5 hours) and 604800 (7 days), which sit far
 * either side of a day, so the split absorbs OpenAI retuning either
 * window without needing a code change. */
const LONG_WINDOW_THRESHOLD_SECONDS = 24 * 60 * 60;

export interface CodexUsageRow {
  window: RateLimitWindow;
  /** Status-bar caption. */
  label: string;
  /** Tooltip row heading. */
  title: string;
  /** Reset line, already formatted for this window's own duration. */
  resetLine: string;
}

interface CodexWindowLayout {
  /** What the leading widget draws. Null only when the payload carried
   * no usable window at all. */
  primary: CodexUsageRow | null;
  /** What the trailing widget draws, or null. */
  secondary: CodexUsageRow | null;
  /** True only when Codex published exactly one window, the one case in
   * which the trailing widget may hide. A payload that could not be
   * classified leaves it false: unknown never means hide. */
  hideWeekly: boolean;
}

function isLong(w: RateLimitWindow): boolean {
  return w.limit_window_seconds > LONG_WINDOW_THRESHOLD_SECONDS;
}

/** Caption and heading for a window, from its own declared length. The
 * 5-hour and 7-day windows keep their familiar names, and any other
 * length is named for what it is. */
function nameFor(w: RateLimitWindow): { label: string; title: string } {
  const seconds = w.limit_window_seconds;
  if (seconds === 18_000) return { label: "5h", title: "5 hour usage limit" };
  if (seconds === 604_800) {
    return { label: "Weekly", title: "Weekly usage limit" };
  }
  if (!isLong(w)) {
    const hours = Math.max(1, Math.round(seconds / 3_600));
    return { label: `${hours}h`, title: `${hours} hour usage limit` };
  }
  const days = Math.max(1, Math.round(seconds / 86_400));
  return { label: `${days}d`, title: `${days} day usage limit` };
}

function toRow(w: RateLimitWindow, label: string, title: string): CodexUsageRow {
  const resetAtMs = w.reset_at * 1000;
  const resetLine = isLong(w)
    ? formatWeeklyReset(resetAtMs)
    : formatFiveHourReset(resetAtMs);
  return { window: w, label, title, resetLine };
}

/** A row captioned from the window itself. */
function toNamedRow(w: RateLimitWindow): CodexUsageRow {
  const { label, title } = nameFor(w);
  return toRow(w, label, title);
}

export function resolveCodexWindows(
  usage: CodexUsageResponse | null
): CodexWindowLayout {
  const published = [
    usage?.rate_limit?.primary_window,
    usage?.rate_limit?.secondary_window,
  ].filter((w): w is RateLimitWindow => w !== null && w !== undefined);

  // Exactly one window. It takes the leading slot, so the bar stays
  // where the user looks, and the trailing widget stands down. A lone
  // 7-day one is captioned "5h/Weekly", being the only limit in force,
  // and any other length is named for itself. Constraint: the count is
  // the test. "No short window" would also match two windows of one
  // class, and drop one of them.
  if (published.length === 1) {
    const only = published[0];
    return {
      primary:
        only.limit_window_seconds === 604_800
          ? toRow(only, "5h/Weekly", "5h / Weekly usage limit")
          : toNamedRow(only),
      secondary: null,
      hideWeekly: true,
    };
  }

  // One window of each class, whichever slot each arrived in.
  const short = published.find((w) => !isLong(w)) ?? null;
  const long = published.find((w) => isLong(w)) ?? null;
  if (short !== null && long !== null) {
    return {
      primary: toNamedRow(short),
      secondary: toNamedRow(long),
      hideWeekly: false,
    };
  }

  // Two windows of one class, such as a 5-hour cap beside a daily one.
  // Both show in arrival order under their own names, since hiding a
  // limit the user is subject to is worse than an odd-looking bar.
  if (published.length >= 2) {
    return {
      primary: toNamedRow(published[0]),
      secondary: toNamedRow(published[1]),
      hideWeekly: false,
    };
  }

  // Nothing readable. No rows, and no hide, so both widgets keep their
  // scaffold.
  return { primary: null, secondary: null, hideWeekly: false };
}
