import { WIDGET } from "../engine/widgetCatalog";
import { claudeUsageBar } from "../shared/claudeUsage/claudeUsageBar";
import type { UsageResponse } from "../shared/claudeUsage/claudeUsageTypes";
import { UsageWidget, type UsageWidgetDescriptor } from "../shared/ui/usageWidget";

/** The trailing Claude usage bar, for the weekly window. */

const descriptor: UsageWidgetDescriptor<UsageResponse> = {
  ...WIDGET.claudeUsageWeekly,
  name: "WAT321: Claude Usage (Weekly)",
  ...claudeUsageBar("Weekly", (data) => data.seven_day?.utilization ?? 0),
};

export class ClaudeUsageWeeklyWidget extends UsageWidget<UsageResponse> {
  constructor() {
    super(descriptor);
  }
}
