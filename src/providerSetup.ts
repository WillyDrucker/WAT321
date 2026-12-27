import * as vscode from "vscode";
import { openWorkspacePath } from "./engine/openWorkspace";
import type { BridgeStageReader } from "./engine/bridgeTypes";
import type { ProviderGroup, ProviderKey, Subscribable } from "./engine/contracts";
import { isProviderActive, setProviderActive } from "./engine/displayMode";
import type { EngineContext } from "./engine/engineContext";
import { readTail } from "./engine/fs/fileReaders";
import { detectResponseComplete } from "./engine/notifications/responseCompleteDetector";
import { isNotificationsEnabled, subscribeToNotifications } from "./engine/notifications/toastNotifier";
import { ClaudeSessionTokenService } from "./sessionTokens/claude/claudeSessionTokenService";
import { CLAUDE_TOKEN_WIDGET } from "./sessionTokens/claude/claudeSessionTokensWidget";
import { readClaudeTurn } from "./sessionTokens/claude/claudeTurnClassifier";
import { parseLastAssistantText as parseClaudeAssistantText } from "./sessionTokens/claude/transcriptParsers";
import { CodexSessionTokenService } from "./sessionTokens/codex/codexSessionTokenService";
import { CODEX_TOKEN_WIDGET } from "./sessionTokens/codex/codexSessionTokensWidget";
import { readCodexTurn } from "./sessionTokens/codex/codexTurnClassifier";
import type { SessionTokenServiceBase } from "./sessionTokens/service/sessionTokenServiceBase";
import { SessionTokenWidget, type SessionTokenWidgetDescriptor } from "./sessionTokens/widget/sessionTokenWidget";
import { endOfTurn, eventsNewestFirst } from "./shared/codexSessions/rolloutEvent";
import { ClaudeUsageService } from "./usage/claude/claudeUsageService";
import { CLAUDE_USAGE_BARS, CLAUDE_USAGE_STATUS } from "./usage/claude/claudeUsageWidgets";
import { CodexUsageService } from "./usage/codex/codexUsageService";
import { CODEX_USAGE_BARS, CODEX_USAGE_STATUS } from "./usage/codex/codexUsageWidgets";
import type { UsageServiceBase } from "./usage/service/usageServiceBase";
import { UsageStatusWidget, type UsageStatusWidgetDescriptor } from "./usage/widget/usageStatusWidget";
import { UsageWidget, type UsageWidgetDescriptor } from "./usage/widget/usageWidget";

/** What Claude and Codex are made of, and how the parts of one start together. The registry decides when. */

interface ProviderParts<TUsage> {
  key: ProviderKey;
  displayName: string;
  createUsageService(): UsageServiceBase<TUsage>;
  usageBars: readonly UsageWidgetDescriptor<TUsage>[];
  usageStatus: UsageStatusWidgetDescriptor;
  createTokenService(workspacePath: string): SessionTokenServiceBase;
  tokenWidget: SessionTokenWidgetDescriptor;
  /** The last answer at the end of a session's file. */
  parseAssistantText: (tail: string) => string;
  /** When its last turn ended. */
  completedTurnAt: (tail: string) => number | null;
}

/** Registers both providers, and the toasts for their finished turns. */
export function registerProviders(ctx: EngineContext, bridgeStage: BridgeStageReader): vscode.Disposable[] {
  registerProvider(ctx, bridgeStage, {
    key: "claude",
    displayName: "Claude",
    createUsageService: () => new ClaudeUsageService(),
    usageBars: CLAUDE_USAGE_BARS,
    usageStatus: CLAUDE_USAGE_STATUS,
    createTokenService: (workspacePath) => new ClaudeSessionTokenService(workspacePath),
    tokenWidget: CLAUDE_TOKEN_WIDGET,
    parseAssistantText: parseClaudeAssistantText,
    completedTurnAt: (tail) => readClaudeTurn(tail).completedAt,
  });
  registerProvider(ctx, bridgeStage, {
    key: "codex",
    displayName: "Codex",
    createUsageService: () => new CodexUsageService(),
    usageBars: CODEX_USAGE_BARS,
    usageStatus: CODEX_USAGE_STATUS,
    createTokenService: (workspacePath) => new CodexSessionTokenService(workspacePath),
    tokenWidget: CODEX_TOKEN_WIDGET,
    parseAssistantText: (tail) => endOfTurn(eventsNewestFirst(tail)) ?? "",
    completedTurnAt: (tail) => readCodexTurn(tail).completedAt,
  });
  return [subscribeToNotifications(ctx.events)];
}

function registerProvider<TUsage>(
  ctx: EngineContext,
  bridgeStage: BridgeStageReader,
  parts: ProviderParts<TUsage>
): void {
  const { key, displayName } = parts;
  ctx.providers.register({ key, displayName }, () =>
    allOrNothing(ctx, key, (own) => startProvider(ctx, bridgeStage, parts, own))
  );
}

type Own = (disposable: vscode.Disposable) => void;

/** Hands each part to `own` as soon as it's there, so a failure later on leaves nothing behind. */
function startProvider<TUsage>(
  ctx: EngineContext,
  bridgeStage: BridgeStageReader,
  parts: ProviderParts<TUsage>,
  own: Own
): Omit<ProviderGroup, "disposables"> {
  const usageService = parts.createUsageService();
  own(usageService);
  const tokenService = parts.createTokenService(openWorkspacePath() ?? "");
  own(tokenService);
  usageService.setActivityProbe(() => tokenService.getLastActivityMs());

  for (const bar of parts.usageBars) showOn(usageService, new UsageWidget(bar), own);
  showOn(usageService, new UsageStatusWidget(parts.usageStatus), own);
  showOn(tokenService, new SessionTokenWidget(parts.tokenWidget, bridgeStage), own);
  followConnection(ctx, parts.key, usageService, own);
  own(
    detectResponseComplete({
      provider: parts.key,
      displayName: parts.displayName,
      tokenService,
      readTail,
      parseAssistantText: parts.parseAssistantText,
      completedTurnAt: parts.completedTurnAt,
      shouldParsePreview: isNotificationsEnabled,
      events: ctx.events,
    })
  );

  usageService.start();
  tokenService.start();
  return { usageService, tokenService };
}

/** Has a widget draw what a service says. */
function showOn<TState>(
  service: Pick<Subscribable<TState>, "subscribe" | "unsubscribe">,
  widget: vscode.Disposable & { update(state: TState): void },
  own: Own
): void {
  own(widget);
  const listener = (state: TState) => widget.update(state);
  own({ dispose: () => service.unsubscribe(listener) });
  service.subscribe(listener);
}

/** Says whether the provider's CLI is there. Without it the provider doesn't count as a second one, for which
 * the items would get smaller and take their own colors. */
function followConnection(
  ctx: EngineContext,
  key: ProviderKey,
  usageService: Pick<Subscribable<{ status: string }>, "subscribe" | "unsubscribe">,
  own: Own
): void {
  let wasConnected = false;
  const listener = (state: { status: string }) => {
    const connected = state.status !== "not-connected";
    if (connected === wasConnected) return;
    wasConnected = connected;
    setProviderActive(key, connected);
    ctx.events.emit(connected ? "provider.connected" : "provider.disconnected", { provider: key });
    ctx.providers.rebroadcastAll();
  };
  own({ dispose: () => usageService.unsubscribe(listener) });
  usageService.subscribe(listener);
}

/** Starts a provider. When that fails half way, what runs already is ended again, the newest first. */
function allOrNothing(
  ctx: EngineContext,
  key: ProviderKey,
  start: (own: Own) => Omit<ProviderGroup, "disposables">
): ProviderGroup {
  const disposables: vscode.Disposable[] = [];
  try {
    return { disposables, ...start((d) => void disposables.push(d)) };
  } catch (err) {
    for (const d of [...disposables].reverse()) {
      try {
        d.dispose();
      } catch {
        // The rest still has to go.
      }
    }
    if (isProviderActive(key)) {
      setProviderActive(key, false);
      ctx.events.emit("provider.disconnected", { provider: key });
      ctx.providers.rebroadcastAll();
    }
    throw err;
  }
}
