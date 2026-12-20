import type { DisplayMode } from "../../engine/displayMode";
import { isProviderActive } from "../../engine/displayMode";
import { getRemainingPct } from "../codexUsage/codexUsageFormatters";
import { codexBandFromRemaining, isHeatmapEnabled } from "./heatmap";
import {
  CLAUDE_BRAND_BLUE,
  CODEX_BRAND_GREEN,
  SESSION_TOKENS_WHITE,
  SESSION_TOKENS_YELLOW,
} from "./hexColors";

/**
 * Text color resolvers for WAT321 widgets. Each returns a hex color, or
 * `undefined` for the theme's own status-bar foreground.
 */

/** The text color of a session token widget at a percent of its
 * auto-compact ceiling. Each widget passes its own thresholds, because
 * a Claude ceiling is the compact trigger itself while a Codex ceiling
 * is the usable window. White from the white threshold, and yellow from
 * the yellow one while the heatmap is on. */
export function getSessionTokenColor(
  pctOfCeiling: number,
  whitePct: number,
  yellowPct: number
): string | undefined {
  if (isHeatmapEnabled() && pctOfCeiling >= yellowPct) return SESSION_TOKENS_YELLOW;
  if (pctOfCeiling >= whitePct) return SESSION_TOKENS_WHITE;
  return undefined;
}

/** The text color of a Claude usage widget: brand blue only with the
 * heatmap on, in minimal mode, while Codex is also connected. The blue
 * marks which provider a bar belongs to, which only means something
 * with two on the bar. */
export function getClaudeTextColor(
  mode: DisplayMode
): string | undefined {
  if (!isHeatmapEnabled()) return undefined;
  if (!isProviderActive("codex")) return undefined;
  if (mode === "minimal") return CLAUDE_BRAND_BLUE;
  return undefined;
}

/** The text color of a Codex usage widget: brand green only with the
 * heatmap on while Claude is also connected, and then in minimal mode
 * or once the window has left its healthy band. */
export function getCodexTextColor(
  mode: DisplayMode,
  usedPct: number
): string | undefined {
  if (!isHeatmapEnabled()) return undefined;
  if (!isProviderActive("claude")) return undefined;
  if (mode === "minimal") return CODEX_BRAND_GREEN;
  if (codexBandFromRemaining(getRemainingPct(usedPct)) !== "healthy") return CODEX_BRAND_GREEN;
  return undefined;
}
