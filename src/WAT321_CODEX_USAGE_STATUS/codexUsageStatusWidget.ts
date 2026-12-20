import { WIDGET } from "../engine/widgetCatalog";
import type { CodexUsageResponse } from "../shared/codexUsage/codexUsageTypes";
import {
  UsageStatusWidget,
  type UsageStatusWidgetDescriptor,
} from "../shared/ui/usageStatusWidget";

/**
 * The Codex usage status label, shown only while the Codex usage
 * service is not ok. Its slot sits between the two Codex bars, so the
 * one word reads next to the bars it explains.
 */

const descriptor: UsageStatusWidgetDescriptor = {
  ...WIDGET.codexUsageStatus,
  name: "WAT321: Codex Usage Status",
  providerName: "Codex",
  providerKey: "codex",
};

export class CodexUsageStatusWidget extends UsageStatusWidget<CodexUsageResponse> {
  constructor() {
    super(descriptor);
  }
}
