import type * as vscode from "vscode";
import { codexBandFromRemaining, renderCodexBar } from "../ui/heatmap";
import type { HeatmapBand } from "../ui/heatmapPalette";
import { AMBER_WARNING, CODEX_BRAND_GREEN, RED_CRITICAL } from "../ui/hexColors";
import { resolveUsageStyle } from "../ui/usageDisplay";
import { buildUsageTooltip } from "../ui/usageTooltipShell";
import { formatPlanLabel, getRemainingPct } from "./codexUsageFormatters";
import type { CodexUsageResponse } from "./codexUsageTypes";
import { resolveCodexWindows, type CodexUsageRow } from "./codexUsageWindows";

/**
 * The Codex usage tooltip: whichever windows Codex publishes, with
 * percents, labels, and bars in the status bar's usage style, so the
 * hover never contradicts the widget. Colors key to remaining percent.
 */

/** The drawn bar's color per band, the same bands as the status-bar
 * heatmap. */
const BAR_COLORS: Readonly<Record<HeatmapBand, string>> = {
  healthy: CODEX_BRAND_GREEN,
  warning: AMBER_WARNING,
  critical: RED_CRITICAL,
};

export function buildTooltip(usage: CodexUsageResponse, fetchedAt: number): vscode.MarkdownString {
  const style = resolveUsageStyle("codex");
  const showUsed = style === "used";
  const pctLabel = showUsed ? "used" : "remaining";
  // Rows come from the resolved layout, so a window Codex no longer
  // publishes leaves no row behind.
  const layout = resolveCodexWindows(usage);
  const rows = [layout.primary, layout.secondary].filter(
    (row): row is CodexUsageRow => row !== null
  );

  // `rate_limit` can come back null. The tooltip then says so, where a
  // heading with nothing under it would say nothing.
  const notes: string[] = [];
  if (rows.length === 0) notes.push("Usage data unavailable");
  if (usage.credits?.has_credits || usage.credits?.unlimited) {
    const balance = usage.credits.unlimited ? "Unlimited" : `$${usage.credits.balance ?? "0"}`;
    notes.push(`Credits: ${balance}`);
  }

  return buildUsageTooltip({
    heading: "Codex usage limits",
    headingIcon: "$(openai)",
    planLabel: formatPlanLabel(usage.plan_type),
    rows: rows.map((row) => {
      const remaining = getRemainingPct(row.window.used_percent);
      const shown = showUsed ? 100 - remaining : remaining;
      return {
        title: row.title,
        valueLabel: `${shown}% ${pctLabel}`,
        resetLine: row.resetLine,
        bar: renderCodexBar(row.window.used_percent, 10, style),
        barFillPct: shown,
        barColor: BAR_COLORS[codexBandFromRemaining(remaining)],
      };
    }),
    notes,
    fetchedAt,
  });
}
