import { WIDGET } from "../../engine/widgetCatalog";
import type { SessionTokenWidgetDescriptor } from "../widget/sessionTokenWidget";

export const CODEX_TOKEN_WIDGET: SessionTokenWidgetDescriptor = {
  ...WIDGET.codexSessionTokens,
  name: "WAT321: Codex Session Tokens",
  provider: "Codex",
  icon: "$(openai)",
  whitePct: 75,
  yellowPct: 85,
  // It can think for more than a minute and a half without a word in its file.
  silentTurnMs: 180_000,
};
