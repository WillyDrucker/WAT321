import { WIDGET } from "../engine/widgetCatalog";
import type { UsageResponse } from "../shared/claudeUsage/claudeUsageTypes";
import {
  UsageStatusWidget,
  type UsageStatusWidgetDescriptor,
} from "../shared/ui/usageStatusWidget";

/**
 * The Claude usage status label, shown only while the Claude usage
 * service is not ok. Its slot sits between the two Claude bars, so the
 * one word reads next to the bars it explains.
 */

const descriptor: UsageStatusWidgetDescriptor = {
  ...WIDGET.claudeUsageStatus,
  name: "WAT321: Claude Usage Status",
  providerName: "Claude",
  providerKey: "claude",
};

export class ClaudeUsageStatusWidget extends UsageStatusWidget<UsageResponse> {
  constructor() {
    super(descriptor);
  }
}
