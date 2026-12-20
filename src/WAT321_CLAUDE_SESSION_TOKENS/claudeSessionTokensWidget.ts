import type { BridgeStageReader } from "../engine/bridgeTypes";
import { WIDGET } from "../engine/widgetCatalog";
import type { SessionTokenWidgetDescriptor } from "../shared/ui/sessionTokens/sessionTokenTypes";
import { SessionTokenWidget } from "../shared/ui/sessionTokens/sessionTokenWidget";
import type { ClaudeTokenWidgetState } from "./claudeSessionTokenTypes";

const descriptor: SessionTokenWidgetDescriptor<ClaudeTokenWidgetState> = {
  ...WIDGET.claudeSessionTokens,
  name: "WAT321: Claude Session Tokens",
  provider: "Claude",
  whitePct: 90,
  yellowPct: 95,
  idlePrefix: "$(claude)",
  activeFrames: ["$(comment)", "$(comment-discussion-quote)"],
  activeStepMs: 1000,
  activeThresholdMs: 3_000,
  getRenderData: ({ session }) => ({
    sessionId: session.sessionId,
    sessionTitle: session.sessionTitle,
    label: session.label,
    modelId: session.modelId,
    effort: session.effort,
    contextUsed: session.contextUsed,
    contextWindowSize: session.contextWindowSize,
    // The bar, the percent, and the count all measure against where
    // auto-compact really fires, so the percent agrees with it.
    ceiling: session.autoCompactEffectiveTokens,
    baselineTokens: 0,
    lastWriteMs: session.lastActiveAt,
    turnState: session.turnState,
    pid: session.pid,
    lastActiveAt: session.source === "lastKnown" ? session.lastActiveAt : undefined,
    claudeTurnInfo: session.turnInfo,
    autoCompactEffectiveTokens: session.autoCompactEffectiveTokens,
    lastCompactTimestamp: session.turnInfo?.lastCompactTimestamp ?? null,
    tokensPerSecond: session.tokensPerSecond,
    compactState: session.compactState,
    workspaceSessionInventory: session.workspaceSessionInventory,
  }),
};

export class ClaudeSessionTokensWidget extends SessionTokenWidget<ClaudeTokenWidgetState> {
  constructor(bridgeStage: BridgeStageReader) {
    super(descriptor, bridgeStage);
  }
}
