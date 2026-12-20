import type { BridgeStageReader } from "../engine/bridgeTypes";
import { WIDGET } from "../engine/widgetCatalog";
import type { SessionTokenWidgetDescriptor } from "../shared/ui/sessionTokens/sessionTokenTypes";
import { SessionTokenWidget } from "../shared/ui/sessionTokens/sessionTokenWidget";
import { CODEX_BASELINE_TOKENS } from "./compactLimits";
import type { CodexTokenWidgetState } from "./codexSessionTokenTypes";

const descriptor: SessionTokenWidgetDescriptor<CodexTokenWidgetState> = {
  ...WIDGET.codexSessionTokens,
  name: "WAT321: Codex Session Tokens",
  provider: "Codex",
  whitePct: 75,
  yellowPct: 85,
  idlePrefix: "$(openai)",
  activeFrames: ["$(comment)", "$(comment-discussion-quote)"],
  activeStepMs: 1000,
  // Constraint: a native Codex turn reasons for tens of seconds with no
  // rollout write (96 seconds was seen), so a turn in progress rides
  // this window. A real end state still ends the indicator at once.
  silentTurnCeilingMs: 180_000,
  getRenderData: ({ session }) => ({
    sessionId: session.sessionId,
    sessionTitle: session.sessionTitle,
    label: session.label,
    modelId: session.modelSlug,
    effort: session.effort,
    contextUsed: session.contextUsed,
    contextWindowSize: session.contextWindowSize,
    ceiling: session.ceilingTokens,
    baselineTokens: CODEX_BASELINE_TOKENS,
    lastWriteMs: session.lastActiveAt,
    turnState: session.turnState,
    stageInfo: session.stageInfo,
    autoCompactEffectiveTokens: session.autoCompactEffectiveTokens,
    lastCompactTimestamp: session.lastCompactTimestamp,
    tokensPerSecond: session.tokensPerSecond,
    compactState: session.compactState,
    workspaceSessionInventory: session.workspaceSessionInventory,
  }),
};

export class CodexSessionTokensWidget extends SessionTokenWidget<CodexTokenWidgetState> {
  constructor(bridgeStage: BridgeStageReader) {
    super(descriptor, bridgeStage);
  }
}
