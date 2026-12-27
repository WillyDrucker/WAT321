import { resetLine } from "../widget/resetLine";
import type { TooltipLimit } from "../widget/usageTooltip";
import type { CodexLimit, CodexUsage } from "./codexUsage";

const HOUR = 3_600;
const DAY = 24 * HOUR;

/** A limit as a bar and the tooltip show it. */
interface CodexUsageRow extends TooltipLimit {
  /** The bar's caption. */
  label: string;
}

/** The account's limits, the short one first. FRICTION: what each is called follows its own length and not
 * its place, since a single weekly limit comes as the `primary_window`, where the 5 hours used to be. */
export function codexUsageRows({ rate_limit }: CodexUsage): CodexUsageRow[] {
  const limits = [rate_limit?.primary_window, rate_limit?.secondary_window].filter((limit) => !!limit);
  // Two long ones keep their order.
  if (limits.length === 2 && isLong(limits[0]) && !isLong(limits[1])) limits.reverse();
  return limits.map((limit) => ({ ...nameOf(limit), usedPct: usedPct(limit), note: resetLine(limit.reset_at * 1_000) }));
}

function isLong(limit: CodexLimit): boolean {
  return limit.limit_window_seconds > DAY;
}

function nameOf(limit: CodexLimit): { label: string; title: string } {
  const seconds = limit.limit_window_seconds;
  if (seconds === 7 * DAY) return { label: "Weekly", title: "Weekly usage limit" };
  const [unit, count] = isLong(limit) ? ["day", seconds / DAY] : ["hour", seconds / HOUR];
  const length = Math.max(1, Math.round(count));
  return { label: `${length}${unit[0]}`, title: `${length} ${unit} usage limit` };
}

/** Right after a reset OpenAI says 1 percent, and ChatGPT shows it as nothing used. */
function usedPct({ used_percent }: CodexLimit): number {
  return used_percent <= 1 ? 0 : Math.min(100, Math.floor(used_percent));
}
