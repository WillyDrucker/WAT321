import * as vscode from "vscode";
import type { BridgeStageReader } from "./engine/bridgeTypes";
import type { ProviderGroup, ProviderKey, Subscribable } from "./engine/contracts";
import { isProviderActive, setProviderActive } from "./engine/displayMode";
import type { EngineContext } from "./engine/engineContext";
import { detectResponseComplete } from "./engine/notifications/responseCompleteDetector";
import { isNotificationsEnabled, subscribeToNotifications } from "./engine/notifications/toastNotifier";
import { ClaudeUsageSharedService } from "./shared/claudeUsage/claudeUsageService";
import { CodexUsageSharedService } from "./shared/codexUsage/codexUsageService";
import { readTail } from "./engine/fs/fileReaders";
import { activateWidget } from "./shared/widgetActivation";
import { parseLastAssistantText as parseCodexAssistantText } from "./shared/codexRollout/assistantTextParser";
import { parseLastAssistantText as parseClaudeAssistantText } from "./WAT321_CLAUDE_SESSION_TOKENS/transcriptParsers";
import { ClaudeSessionTokenService } from "./WAT321_CLAUDE_SESSION_TOKENS/claudeSessionTokenService";
import { isClaudeTurnComplete, readClaudeTurn } from "./WAT321_CLAUDE_SESSION_TOKENS/claudeTurnClassifier";
import { ClaudeSessionTokensWidget } from "./WAT321_CLAUDE_SESSION_TOKENS/claudeSessionTokensWidget";
import { ClaudeUsageStatusWidget } from "./WAT321_CLAUDE_USAGE_STATUS/claudeUsageStatusWidget";
import { ClaudeUsage5hWidget } from "./WAT321_CLAUDE_USAGE_5H/claudeUsage5hWidget";
import { ClaudeUsageWeeklyWidget } from "./WAT321_CLAUDE_USAGE_WEEKLY/claudeUsageWeeklyWidget";
import { isCodexTurnComplete, readCodexTurn } from "./WAT321_CODEX_SESSION_TOKENS/codexTurnClassifier";
import { CodexSessionTokenService } from "./WAT321_CODEX_SESSION_TOKENS/codexSessionTokenService";
import { CodexSessionTokensWidget } from "./WAT321_CODEX_SESSION_TOKENS/codexSessionTokensWidget";
import { CodexUsageStatusWidget } from "./WAT321_CODEX_USAGE_STATUS/codexUsageStatusWidget";
import { CodexUsage5hWidget } from "./WAT321_CODEX_USAGE_5H/codexUsage5hWidget";
import { CodexUsageWeeklyWidget } from "./WAT321_CODEX_USAGE_WEEKLY/codexUsageWeeklyWidget";

/**
 * Provider wiring. Each provider registers a descriptor and a factory
 * that builds its services and widgets, and the registry decides when a
 * factory runs.
 */

function getWorkspacePath(): string {
  return vscode.workspace.workspaceFolders?.[0]?.uri.fsPath ?? "";
}

type Own = (disposable: vscode.Disposable) => void;

/** Keep the display mode's connected flag in step with the usage
 * service. An activated provider whose CLI is missing reports
 * `not-connected` and must not count toward Auto density or the
 * two-provider colors. Disabling a provider disposes this watcher, so
 * the settings handler clears the flag for itself. */
function watchProviderAvailability(
  key: ProviderKey,
  usageService: Pick<Subscribable<{ status: string }>, "subscribe" | "unsubscribe">,
  ctx: EngineContext,
  own: Own
): void {
  let wasConnected = false;
  const listener = (state: { status: string }) => {
    const nowConnected = state.status !== "not-connected";
    if (nowConnected === wasConnected) return;
    wasConnected = nowConnected;
    setProviderActive(key, nowConnected);
    ctx.events.emit(
      nowConnected ? "provider.connected" : "provider.disconnected",
      { provider: key }
    );
    ctx.providers.rebroadcastAll();
  };
  own({ dispose: () => usageService.unsubscribe(listener) });
  usageService.subscribe(listener);
}

/** Builds a provider's group so a failure part way leaves nothing
 * behind. Each piece is owned the moment it exists, services first, so
 * when a construction, a first render, or a start throws, everything
 * built so far is disposed newest first and a connection the group
 * reported is taken back before the error goes on. */
function buildProviderGroup(
  ctx: EngineContext,
  key: ProviderKey,
  build: (own: Own) => Omit<ProviderGroup, "disposables">
): ProviderGroup {
  const disposables: vscode.Disposable[] = [];
  try {
    return { disposables, ...build((d) => void disposables.push(d)) };
  } catch (err) {
    for (const d of [...disposables].reverse()) {
      try {
        d.dispose();
      } catch {
        // the rest still unwinds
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

/** Register both providers and the notification consumer. Called
 * once, after Epic Handshake has activated: its stage reader is what
 * the session-token widgets animate a bridge turn from. */
export function registerProviders(
  ctx: EngineContext,
  bridgeStage: BridgeStageReader
): vscode.Disposable[] {
  ctx.providers.register(
    { key: "claude", displayName: "Claude" },
    () => buildClaudeGroup(ctx, bridgeStage)
  );
  ctx.providers.register(
    { key: "codex", displayName: "Codex" },
    () => buildCodexGroup(ctx, bridgeStage)
  );

  return [
    subscribeToNotifications(ctx.events),
  ];
}

function buildClaudeGroup(
  ctx: EngineContext,
  bridgeStage: BridgeStageReader
): ProviderGroup {
  return buildProviderGroup(ctx, "claude", (own) => {
    const usageService = new ClaudeUsageSharedService();
    own({ dispose: () => usageService.dispose() });
    const tokenService = new ClaudeSessionTokenService(getWorkspacePath());
    own({ dispose: () => tokenService.dispose() });
    usageService.setActivityProbe(() => tokenService.getLastActivityMs());

    activateWidget(usageService, new ClaudeUsage5hWidget(), own);
    activateWidget(usageService, new ClaudeUsageStatusWidget(), own);
    activateWidget(usageService, new ClaudeUsageWeeklyWidget(), own);
    activateWidget(tokenService, new ClaudeSessionTokensWidget(bridgeStage), own);
    watchProviderAvailability("claude", usageService, ctx, own);
    own(
      detectResponseComplete({
        provider: "claude",
        displayName: ctx.providers.getDescriptor("claude")?.displayName ?? "Claude",
        tokenService,
        readTail,
        parseAssistantText: parseClaudeAssistantText,
        isTurnComplete: isClaudeTurnComplete,
        completedTurnAt: (tail) => readClaudeTurn(tail).completedAt,
        shouldParsePreview: isNotificationsEnabled,
        events: ctx.events,
      })
    );

    usageService.start();
    tokenService.start();
    return { usageService, tokenService };
  });
}

function buildCodexGroup(
  ctx: EngineContext,
  bridgeStage: BridgeStageReader
): ProviderGroup {
  return buildProviderGroup(ctx, "codex", (own) => {
    const usageService = new CodexUsageSharedService();
    own({ dispose: () => usageService.dispose() });
    const tokenService = new CodexSessionTokenService(getWorkspacePath());
    own({ dispose: () => tokenService.dispose() });
    usageService.setActivityProbe(() => tokenService.getLastActivityMs());

    activateWidget(usageService, new CodexUsage5hWidget(), own);
    activateWidget(usageService, new CodexUsageStatusWidget(), own);
    activateWidget(usageService, new CodexUsageWeeklyWidget(), own);
    activateWidget(tokenService, new CodexSessionTokensWidget(bridgeStage), own);
    watchProviderAvailability("codex", usageService, ctx, own);
    own(
      detectResponseComplete({
        provider: "codex",
        displayName: ctx.providers.getDescriptor("codex")?.displayName ?? "Codex",
        tokenService,
        readTail,
        parseAssistantText: parseCodexAssistantText,
        isTurnComplete: isCodexTurnComplete,
        completedTurnAt: (tail) => readCodexTurn(tail).completedAt,
        shouldParsePreview: isNotificationsEnabled,
        events: ctx.events,
      })
    );

    usageService.start();
    tokenService.start();
    return { usageService, tokenService };
  });
}
