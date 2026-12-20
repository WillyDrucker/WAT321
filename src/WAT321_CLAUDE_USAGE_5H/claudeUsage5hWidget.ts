import { WIDGET } from "../engine/widgetCatalog";
import { claudeUsageBar } from "../shared/claudeUsage/claudeUsageBar";
import type { UsageResponse } from "../shared/claudeUsage/claudeUsageTypes";
import { fiveHourRetiredByPayload, fiveHourRetiredByPlan } from "../shared/claudeUsage/claudeUsageWindows";
import { UsageWidget, type UsageWidgetDescriptor } from "../shared/ui/usageWidget";

/**
 * The leading Claude usage bar, for the 5-hour session window. It leaves
 * the status bar when the account has no 5-hour limit, as on a verified
 * Ultra plan, and the weekly bar carries on alone until the limit returns.
 */

const descriptor: UsageWidgetDescriptor<UsageResponse> = {
  ...WIDGET.claudeUsage5H,
  name: "WAT321: Claude Usage (5h)",
  ...claudeUsageBar("5h", (data) => data.five_hour?.utilization ?? 0),
  shouldHide: fiveHourRetiredByPayload,
  shouldHideWithoutData: fiveHourRetiredByPlan,
};

export class ClaudeUsage5hWidget extends UsageWidget<UsageResponse> {
  constructor() {
    super(descriptor);
  }
}
