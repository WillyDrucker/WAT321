import * as vscode from "vscode";
import type { DisplayMode } from "../../engine/displayMode";
import { SETTING } from "../../engine/settingsKeys";
import { SQUARE_BLACK, SQUARE_YELLOW } from "./emojiSquares";

const BAR_WIDTH = 10;

/** 1234 is "1k", 150000 is "150k" and 1500000 is "1.5M". */
export function formatTokens(tokens: number): string {
  if (tokens < 1_000) return `${tokens}`;
  if (tokens < 1_000_000) return `${Math.round(tokens / 1_000)}k`;
  const millions = tokens / 1_000_000;
  return `${Number.isInteger(millions) ? millions : millions.toFixed(1)}M`;
}

export function formatPct(pct: number): string {
  return `${Math.round(pct)}%`;
}

/** How full a session is, from 0 to 100. The baseline is taken off on both sides. */
export function percentOfCeiling(used: number, ceiling: number, baseline: number): number {
  const room = ceiling - baseline;
  return room <= 0 ? 0 : Math.min(100, Math.round((Math.max(0, used - baseline) / room) * 100));
}

export function makeTokenBar(pct: number): string {
  const filled = Math.round((Math.max(0, Math.min(100, pct)) / 100) * BAR_WIDTH);
  return SQUARE_YELLOW.repeat(filled) + SQUARE_BLACK.repeat(BAR_WIDTH - filled);
}

/** The speed behind an item's text, with one decimal below 10, or a slow local model at 3.4 would read as 3.
 * "" when there's none, when the user doesn't want it, and where there's no room. */
export function tpsSuffix(tokensPerSecond: number | null, mode: DisplayMode): string {
  if (mode === "minimal" || tokensPerSecond === null || tokensPerSecond <= 0) return "";
  if (!vscode.workspace.getConfiguration("wat321").get<boolean>(SETTING.enableTokensPerSecondCounters, false)) return "";
  return ` ${tokensPerSecond >= 10 ? Math.round(tokensPerSecond) : tokensPerSecond.toFixed(1)}tps`;
}
