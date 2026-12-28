import { isHeatmapEnabled, isProviderActive, type DisplayMode } from "../../engine/displayMode";
import { WIDGET } from "../../engine/widgetCatalog";
import { CODEX_BRAND_GREEN } from "../../shared/ui/hexColors";
import { usageBand } from "../widget/usageBar";
import type { UsageStatusWidgetDescriptor } from "../widget/usageStatusWidget";
import type { UsageWidgetDescriptor } from "../widget/usageWidget";
import { CODEX } from "./codexBrand";
import type { CodexUsage } from "./codexUsage";
import { codexUsageRows } from "./codexUsageRows";
import { buildCodexUsageTooltip } from "./codexUsageTooltip";

const BAR = {
  brand: CODEX,
  buildTooltip: buildCodexUsageTooltip,
  // Next to Claude's the color says whose text it is, where there's no bar or the bar has another color.
  textColor: (mode: DisplayMode, usedPct: number): string | undefined =>
    isHeatmapEnabled() && isProviderActive("claude") && (mode === "minimal" || usageBand(usedPct, CODEX) !== "healthy")
      ? CODEX_BRAND_GREEN
      : undefined,
};

/** The first bar has the account's first limit and the second its second, whatever they are. */
export const CODEX_USAGE_BARS: UsageWidgetDescriptor<CodexUsage>[] = [
  {
    ...WIDGET.codexUsage5H,
    ...BAR,
    name: "WAT321: Codex Usage (5h)",
    label: (usage) => (usage && codexUsageRows(usage)[0]?.label) ?? "5h",
    usedPct: (usage) => codexUsageRows(usage)[0]?.usedPct ?? null,
    isMissing: () => false,
  },
  {
    ...WIDGET.codexUsageWeekly,
    ...BAR,
    name: "WAT321: Codex Usage (Weekly)",
    label: (usage) => (usage && codexUsageRows(usage)[1]?.label) ?? "Weekly",
    usedPct: (usage) => codexUsageRows(usage)[1]?.usedPct ?? null,
    isMissing: (usage) => usage !== null && codexUsageRows(usage).length === 1,
  },
];

export const CODEX_USAGE_STATUS: UsageStatusWidgetDescriptor = {
  ...WIDGET.codexUsageStatus,
  name: "WAT321: Codex Usage Status",
  brand: CODEX,
};
