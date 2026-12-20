import * as vscode from "vscode";
import { SETTING } from "../../engine/settingsKeys";
import { getRemainingPct } from "../codexUsage/codexUsageFormatters";
import {
  buildRemainingHeatmapBar,
  buildUsedHeatmapBar,
  heatmapBand,
  type HeatmapGates,
} from "./heatmapBar";
import { SQUARE_BLUE, SQUARE_GREEN, type HeatmapBand } from "./heatmapPalette";
import { makeProgressBar } from "./progressBar";
import type { UsageStyle } from "./usageDisplay";

/**
 * The dispatch point for every usage bar, on the status bar and in the
 * tooltips, and the home of each provider's color gates. With the
 * heatmap off, every bar is a plain provider fill.
 */

/** Claude's bars turn yellow at 70 percent used and red at 85, which
 * fall on cell edges in both the 10-wide and the 5-wide bar. */
const CLAUDE_GATES: HeatmapGates = {
  yellowUsedPct: 70,
  redUsedPct: 85,
  baseCell: SQUARE_BLUE,
};

/** Codex's bars turn at 40 and 25 percent remaining, the bands the
 * ChatGPT usage dashboard draws, written here on the used scale. */
const CODEX_GATES: HeatmapGates = {
  yellowUsedPct: 60,
  redUsedPct: 75,
  baseCell: SQUARE_GREEN,
};

/** Is `wat321.enableHeatmap` on? Gates every heatmap coloring, bars and
 * text alike. Read fresh on every call so a toggle applies at once. */
export function isHeatmapEnabled(): boolean {
  return vscode.workspace
    .getConfiguration("wat321")
    .get<boolean>(SETTING.enableHeatmap, true);
}

/** The band a Claude used percentage falls in. With the heatmap off
 * every percentage is healthy, so a tooltip bar keeps the plain fill. */
export function claudeBand(usedPct: number): HeatmapBand {
  return isHeatmapEnabled() ? heatmapBand(usedPct, CLAUDE_GATES) : "healthy";
}

/** The band a Codex remaining percentage falls in, healthy with the
 * heatmap off. */
export function codexBandFromRemaining(remainingPct: number): HeatmapBand {
  return isHeatmapEnabled() ? heatmapBand(100 - remainingPct, CODEX_GATES) : "healthy";
}

/** A Claude usage bar `width` cells wide in the given style, defaulting
 * to Claude's native used style. */
export function renderClaudeBar(
  usedPct: number,
  width: number = 10,
  style: UsageStyle = "used"
): string {
  const remaining = style === "remaining";
  if (isHeatmapEnabled()) {
    return remaining
      ? buildRemainingHeatmapBar(usedPct, width, CLAUDE_GATES)
      : buildUsedHeatmapBar(usedPct, width, CLAUDE_GATES);
  }
  const fillPct = remaining ? 100 - Math.max(0, Math.min(100, usedPct)) : usedPct;
  return makeProgressBar(fillPct, width, SQUARE_BLUE);
}

/** A Codex usage bar `width` cells wide in the given style, defaulting
 * to Codex's native remaining style, which reads through the same 1%
 * floor as the widget percent. */
export function renderCodexBar(
  usedPct: number,
  width: number = 10,
  style: UsageStyle = "remaining"
): string {
  const used = style === "used";
  if (isHeatmapEnabled()) {
    return used
      ? buildUsedHeatmapBar(usedPct, width, CODEX_GATES)
      : buildRemainingHeatmapBar(usedPct, width, CODEX_GATES);
  }
  return makeProgressBar(used ? usedPct : getRemainingPct(usedPct), width, SQUARE_GREEN);
}
