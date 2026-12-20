import type * as vscode from "vscode";
import { readClaudePlan } from "../providers/claude/credentials";
import { claudeBand, renderClaudeBar } from "../ui/heatmap";
import type { HeatmapBand } from "../ui/heatmapPalette";
import { AMBER_WARNING, CLAUDE_BAR_BLUE, RED_CRITICAL } from "../ui/hexColors";
import { formatFiveHourReset, formatWeeklyReset } from "../ui/resetFormatters";
import { resolveUsageStyle } from "../ui/usageDisplay";
import { buildUsageTooltip } from "../ui/usageTooltipShell";
import { formatPlanLabel } from "./claudeUsageFormatters";
import type { UsageResponse } from "./claudeUsageTypes";
import { fiveHourRetiredByPayload } from "./claudeUsageWindows";

/**
 * The Claude usage tooltip: each window the account has, with percents,
 * labels, and bars in the status bar's usage style, so the hover never
 * contradicts the widget. Colors key to used percent.
 */

/** The drawn bar's color per band, the same bands as the status-bar
 * heatmap. */
const BAR_COLORS: Readonly<Record<HeatmapBand, string>> = {
  healthy: CLAUDE_BAR_BLUE,
  warning: AMBER_WARNING,
  critical: RED_CRITICAL,
};

function resetLine(iso: string | undefined, format: (ms: number) => string): string {
  const ms = iso ? new Date(iso).getTime() : Number.NaN;
  return Number.isFinite(ms) ? format(ms) : "Resets unknown";
}

export function buildTooltip(usage: UsageResponse, fetchedAt: number): vscode.MarkdownString {
  const style = resolveUsageStyle("claude");
  const showRemaining = style === "remaining";
  const pctLabel = showRemaining ? "remaining" : "used";
  const sessionRow = {
    title: "Current session (5hr)",
    usedPct: usage.five_hour?.utilization ?? 0,
    resetLine: resetLine(usage.five_hour?.resets_at, formatFiveHourReset),
  };
  const weeklyRow = {
    title: "Weekly limits",
    usedPct: usage.seven_day?.utilization ?? 0,
    resetLine: resetLine(usage.seven_day?.resets_at, formatWeeklyReset),
  };
  // A plan with no 5-hour limit leaves no session row behind, so the
  // hover never draws an empty bar over "Resets unknown".
  const windows = fiveHourRetiredByPayload(usage) ? [weeklyRow] : [sessionRow, weeklyRow];

  return buildUsageTooltip({
    heading: "Claude usage limits",
    headingIcon: "$(claude)",
    planLabel: formatPlanLabel(readClaudePlan()),
    rows: windows.map((row) => {
      const shown = showRemaining ? Math.max(0, 100 - row.usedPct) : row.usedPct;
      return {
        title: row.title,
        valueLabel: `${shown}% ${pctLabel}`,
        resetLine: row.resetLine,
        bar: renderClaudeBar(row.usedPct, 10, style),
        barFillPct: shown,
        barColor: BAR_COLORS[claudeBand(row.usedPct)],
      };
    }),
    fetchedAt,
  });
}
