import { renderCodexBar } from "../ui/heatmap";
import { getCodexTextColor } from "../ui/textColors";
import { resolveUsageStyle } from "../ui/usageDisplay";
import { percentText, type UsageBarParts } from "../ui/usageWidget";
import { getRemainingPct } from "./codexUsageFormatters";
import { parseCodexUsage } from "./codexUsagePayload";
import { buildTooltip } from "./codexUsageTooltip";
import type { CodexUsageResponse } from "./codexUsageTypes";
import { resolveCodexWindows } from "./codexUsageWindows";

/**
 * Everything a Codex usage bar draws apart from which window it shows:
 * the percent in the user's usage style, the bar, the text color, and
 * the status-bar text. `slot` picks the row of the resolved layout, and
 * never a raw API slot. Constraint: reading `primary_window` directly
 * is what once put a 7-day window behind a 5-hour caption. Both Codex
 * bars are built from this, so the two cannot drift apart.
 */
export function codexUsageBar(
  slot: "primary" | "secondary",
  fallbackLabel: string
): UsageBarParts<CodexUsageResponse> {
  const rowOf = (data: CodexUsageResponse) => resolveCodexWindows(data)[slot];
  const toUsedScale = (pct: number): number =>
    resolveUsageStyle("codex") === "used" ? pct : 100 - pct;
  return {
    providerName: "Codex",
    providerKey: "codex",
    parsePayload: parseCodexUsage,
    // A payload with no window for this bar, such as credits with no
    // quota rows, reads as unknown and never as a bar at zero.
    getDisplayPct: (data) => {
      const row = rowOf(data);
      if (row === null) return null;
      const remainingPct = getRemainingPct(row.window.used_percent);
      return resolveUsageStyle("codex") === "used" ? 100 - remainingPct : remainingPct;
    },
    renderBar: (pct, width) =>
      renderCodexBar(toUsedScale(pct), width, resolveUsageStyle("codex")),
    buildTooltip,
    getTextColor: (mode, pct) => getCodexTextColor(mode, toUsedScale(pct)),
    formatText: (mode, pct, bar5, bar10, data) => {
      // The caption follows the window it sits on. The fallback serves
      // the scaffold drawn before any payload.
      const label = (data !== null ? rowOf(data)?.label : undefined) ?? fallbackLabel;
      const shown = percentText(pct);
      if (mode === "minimal") return `$(openai) ${label} [${shown}]`;
      if (mode === "compact") return `$(openai) ${label} ${bar5} ${shown}`;
      return `$(openai) ${label} ${bar10} ${shown}`;
    },
  };
}
