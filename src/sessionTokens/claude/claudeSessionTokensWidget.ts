import { WIDGET } from "../../engine/widgetCatalog";
import type { SessionTokenWidgetDescriptor } from "../widget/sessionTokenWidget";

export const CLAUDE_TOKEN_WIDGET: SessionTokenWidgetDescriptor = {
  ...WIDGET.claudeSessionTokens,
  name: "WAT321: Claude Session Tokens",
  provider: "Claude",
  icon: "$(claude)",
  whitePct: 90,
  yellowPct: 95,
  silentTurnMs: 30_000,
};
