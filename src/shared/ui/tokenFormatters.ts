import * as vscode from "vscode";
import type { DisplayMode } from "../../engine/displayMode";
import { SETTING } from "../../engine/settingsKeys";
import { SQUARE_YELLOW } from "./heatmapPalette";
import { makeProgressBar } from "./progressBar";

/**
 * The text pieces of the session-token widgets: the compact token count,
 * the percent, the yellow context bar, and the tokens-per-second suffix.
 */

const BAR_WIDTH = 10;

/** A token count in compact form: 1234 is "1k", 150000 is "150k", and
 * 1500000 is "1.5M". */
export function formatTokens(tokens: number): string {
  if (tokens >= 1_000_000) {
    const m = tokens / 1_000_000;
    return m % 1 === 0 ? `${m}M` : `${m.toFixed(1)}M`;
  }
  if (tokens >= 1_000) {
    const k = Math.round(tokens / 1_000);
    return `${k}k`;
  }
  return `${tokens}`;
}

/** A whole-number percent. */
export function formatPct(pct: number): string {
  return `${Math.round(pct)}%`;
}

/** Percent of the ceiling in use, whole and capped at 100. The baseline
 * comes off both sides first. */
export function percentOfCeiling(used: number, ceiling: number, baseline: number): number {
  const room = Math.max(0, ceiling - baseline);
  if (room <= 0) return 0;
  return Math.min(100, Math.round((Math.max(0, used - baseline) / room) * 100));
}

/** The session-token context bar: yellow cells over black. */
export function makeTokenBar(pct: number, width: number = BAR_WIDTH): string {
  return makeProgressBar(pct, width, SQUARE_YELLOW);
}

/** The tokens-per-second suffix of the widget text, with one decimal
 * below 10 so a slow local model at 3.4 does not read as 3. Empty in
 * minimal mode, with the counters setting off, and before the first
 * reading, so a fresh session never shows "0tps". */
export function tpsSuffix(
  tps: number | null | undefined,
  mode: DisplayMode
): string {
  if (mode === "minimal") return "";
  if (
    !vscode.workspace
      .getConfiguration("wat321")
      .get<boolean>(SETTING.enableTokensPerSecondCounters, false)
  ) {
    return "";
  }
  if (typeof tps !== "number" || tps <= 0) return "";
  const formatted = tps >= 10 ? `${Math.round(tps)}` : tps.toFixed(1);
  return ` ${formatted}tps`;
}
