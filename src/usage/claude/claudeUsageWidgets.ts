import { isHeatmapEnabled, isProviderActive, type DisplayMode } from "../../engine/displayMode";
import { WIDGET } from "../../engine/widgetCatalog";
import { CLAUDE_BRAND_BLUE } from "../../shared/ui/hexColors";
import type { UsageStatusWidgetDescriptor } from "../widget/usageStatusWidget";
import type { UsageWidgetDescriptor } from "../widget/usageWidget";
import { CLAUDE } from "./claudeBrand";
import { hasNoSessionLimit, hasNoWeeklyLimit, type ClaudeUsage } from "./claudeUsage";
import { buildClaudeUsageTooltip, claudeUsedPct } from "./claudeUsageTooltip";
import { readClaudePlan } from "./credentials";

const BAR = {
  brand: CLAUDE,
  buildTooltip: buildClaudeUsageTooltip,
  // Without a bar the color says whose text it is, which only matters next to Codex's.
  textColor: (mode: DisplayMode): string | undefined =>
    mode === "minimal" && isHeatmapEnabled() && isProviderActive("codex") ? CLAUDE_BRAND_BLUE : undefined,
};

export const CLAUDE_USAGE_BARS: UsageWidgetDescriptor<ClaudeUsage>[] = [
  {
    ...WIDGET.claudeUsage5H,
    ...BAR,
    name: "WAT321: Claude Usage (5h)",
    label: () => "5h",
    usedPct: ({ five_hour }) => five_hour && claudeUsedPct(five_hour),
    // An account on Ultra has none once it's verified, so its bar would only show until the first answer.
    isMissing: (usage) => (usage === null ? readClaudePlan() === "ultra" : hasNoSessionLimit(usage)),
  },
  {
    ...WIDGET.claudeUsageWeekly,
    ...BAR,
    name: "WAT321: Claude Usage (Weekly)",
    label: () => "Weekly",
    usedPct: ({ seven_day }) => seven_day && claudeUsedPct(seven_day),
    isMissing: (usage) => usage !== null && hasNoWeeklyLimit(usage),
  },
];

export const CLAUDE_USAGE_STATUS: UsageStatusWidgetDescriptor = {
  ...WIDGET.claudeUsageStatus,
  name: "WAT321: Claude Usage Status",
  brand: CLAUDE,
};
