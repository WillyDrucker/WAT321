import { renderClaudeBar } from "../ui/heatmap";
import { getClaudeTextColor } from "../ui/textColors";
import { resolveUsageStyle } from "../ui/usageDisplay";
import { percentText, type UsageBarParts } from "../ui/usageWidget";
import { parseClaudeUsage } from "./claudeUsagePayload";
import { buildTooltip } from "./claudeUsageTooltip";
import type { UsageResponse } from "./claudeUsageTypes";

/**
 * Everything a Claude usage bar draws apart from its own window: the
 * percent in the user's usage style, the bar, the text color, and the
 * status-bar text under `label`. Both Claude bars are built from it, so
 * the two cannot drift apart.
 */
export function claudeUsageBar(
  label: string,
  usedPctOf: (data: UsageResponse) => number
): UsageBarParts<UsageResponse> {
  return {
    providerName: "Claude",
    providerKey: "claude",
    parsePayload: parseClaudeUsage,
    getDisplayPct: (data) => {
      const usedPct = usedPctOf(data);
      if (resolveUsageStyle("claude") === "remaining") {
        return Math.max(0, Math.min(100, 100 - usedPct));
      }
      return usedPct;
    },
    renderBar: (pct, width) => {
      const style = resolveUsageStyle("claude");
      return renderClaudeBar(style === "remaining" ? 100 - pct : pct, width, style);
    },
    buildTooltip,
    getTextColor: (mode) => getClaudeTextColor(mode),
    formatText: (mode, pct, bar5, bar10) => {
      const shown = percentText(pct);
      if (mode === "minimal") return `$(claude) ${label} [${shown}]`;
      if (mode === "compact") return `$(claude) ${label} ${bar5} ${shown}`;
      return `$(claude) ${label} ${bar10} ${shown}`;
    },
  };
}
