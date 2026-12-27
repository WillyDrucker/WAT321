import { isHeatmapEnabled } from "../../engine/displayMode";
import { SQUARE_BLACK, SQUARE_RED, SQUARE_YELLOW } from "../../shared/ui/emojiSquares";
import { AMBER_WARNING, RED_CRITICAL } from "../../shared/ui/hexColors";
import type { UsageBrand } from "./usageBrand";
import type { UsageStyle } from "./usageStyle";

type UsageBand = "healthy" | "warning" | "critical";

/** How close to the limit it is. Always healthy with the heatmap off, so every bar keeps its own color. */
export function usageBand(usedPct: number, { yellowFromPct, redFromPct }: UsageBrand): UsageBand {
  if (!isHeatmapEnabled() || usedPct < yellowFromPct) return "healthy";
  return usedPct < redFromPct ? "warning" : "critical";
}

export function usageBarColor(usedPct: number, brand: UsageBrand): string {
  return { healthy: brand.barColor, warning: AMBER_WARNING, critical: RED_CRITICAL }[usageBand(usedPct, brand)];
}

export function emptyBar(width: number): string {
  return SQUARE_BLACK.repeat(width);
}

/** A bar of emoji. One that fills only warns with its last cells. One that drains has just a few cells left
 * by then, and warns with all of them. */
export function usageBar(usedPct: number, width: number, style: UsageStyle, brand: UsageBrand): string {
  const used = Math.max(0, Math.min(100, usedPct));
  const band = usageBand(used, brand);
  const alert = { healthy: brand.square, warning: SQUARE_YELLOW, critical: SQUARE_RED }[band];
  const cellsAt = (pct: number): number => Math.round((pct / 100) * width);

  if (style === "remaining") {
    // A cell stays lit until all is used, since an empty bar looks like no answer.
    const lit = Math.max(band === "critical" && used < 100 ? 1 : 0, cellsAt(100 - used));
    return alert.repeat(lit) + emptyBar(width - lit);
  }
  const lit = cellsAt(used);
  const alertFrom = band === "critical" ? brand.redFromPct : brand.yellowFromPct;
  const own = used >= 100 ? 0 : Math.min(lit, Math.max(0, cellsAt(alertFrom) - 1));
  return brand.square.repeat(own) + alert.repeat(lit - own) + emptyBar(width - lit);
}
