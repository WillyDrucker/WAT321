import { WIDGET } from "../engine/widgetCatalog";
import { codexUsageBar } from "../shared/codexUsage/codexUsageBar";
import type { CodexUsageResponse } from "../shared/codexUsage/codexUsageTypes";
import { resolveCodexWindows } from "../shared/codexUsage/codexUsageWindows";
import { UsageWidget, type UsageWidgetDescriptor } from "../shared/ui/usageWidget";

/**
 * The trailing Codex usage bar, shown only while Codex publishes two
 * rate-limit windows. With a single window it leaves the status bar and
 * the leading bar carries the limit. Constraint: a window that is not
 * there reports 0 percent used, which reads as 100 percent remaining,
 * so without the hide it would sit as a permanently full green bar.
 * The payload in hand decides, so a restored window is back on the next
 * poll.
 */

const descriptor: UsageWidgetDescriptor<CodexUsageResponse> = {
  ...WIDGET.codexUsageWeekly,
  name: "WAT321: Codex Usage (Weekly)",
  ...codexUsageBar("secondary", "Weekly"),
  // Hidden only when Codex published exactly one window. A payload that
  // could not be read keeps the bar up.
  shouldHide: (data) => resolveCodexWindows(data).hideWeekly,
};

export class CodexUsageWeeklyWidget extends UsageWidget<CodexUsageResponse> {
  constructor() {
    super(descriptor);
  }
}
