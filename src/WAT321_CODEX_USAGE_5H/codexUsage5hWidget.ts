import { WIDGET } from "../engine/widgetCatalog";
import { codexUsageBar } from "../shared/codexUsage/codexUsageBar";
import type { CodexUsageResponse } from "../shared/codexUsage/codexUsageTypes";
import { UsageWidget, type UsageWidgetDescriptor } from "../shared/ui/usageWidget";

/**
 * The leading Codex usage bar. It shows the 5-hour window when Codex
 * publishes one, and the only window when Codex publishes one alone, as
 * on payloads where OpenAI dropped the 5-hour cap for a single weekly
 * limit. The bar keeps this slot in both layouts, so it does not move
 * across the status bar when the shape changes, and its caption follows
 * the data: "5h", or "5h/Weekly" for the single window.
 */

const descriptor: UsageWidgetDescriptor<CodexUsageResponse> = {
  ...WIDGET.codexUsage5H,
  name: "WAT321: Codex Usage (5h)",
  ...codexUsageBar("primary", "5h"),
};

export class CodexUsage5hWidget extends UsageWidget<CodexUsageResponse> {
  constructor() {
    super(descriptor);
  }
}
