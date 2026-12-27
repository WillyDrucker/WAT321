// A provider's session service with its item on the status bar and the toasts it raises, the way
// `providerSetup` puts them together. No timer runs: `look` is one look at the files.
import { standIn, workspace } from "./extensionHost.mjs";
import { basename } from "node:path";
import { EventHub } from "../../out/engine/eventHub.js";
import { detectResponseComplete } from "../../out/engine/notifications/responseCompleteDetector.js";
import { readTail } from "../../out/engine/fs/fileReaders.js";
import { ClaudeSessionTokenService } from "../../out/sessionTokens/claude/claudeSessionTokenService.js";
import { CLAUDE_TOKEN_WIDGET } from "../../out/sessionTokens/claude/claudeSessionTokensWidget.js";
import { readClaudeTurn } from "../../out/sessionTokens/claude/claudeTurnClassifier.js";
import { parseLastAssistantText } from "../../out/sessionTokens/claude/transcriptParsers.js";
import { CodexSessionTokenService } from "../../out/sessionTokens/codex/codexSessionTokenService.js";
import { CODEX_TOKEN_WIDGET } from "../../out/sessionTokens/codex/codexSessionTokensWidget.js";
import { readCodexTurn } from "../../out/sessionTokens/codex/codexTurnClassifier.js";
import { SessionTokenWidget } from "../../out/sessionTokens/widget/sessionTokenWidget.js";
import { endOfTurn, eventsNewestFirst } from "../../out/shared/codexSessions/rolloutEvent.js";

const PROVIDERS = {
  claude: { Service: ClaudeSessionTokenService, descriptor: CLAUDE_TOKEN_WIDGET, readTurn: readClaudeTurn, parseAssistantText: parseLastAssistantText },
  codex: { Service: CodexSessionTokenService, descriptor: CODEX_TOKEN_WIDGET, readTurn: readCodexTurn, parseAssistantText: (tail) => endOfTurn(eventsNewestFirst(tail)) ?? "" },
};

/** `t` is the running test, which puts everything away at its end. */
export function openSessionWidget(t, provider, folder = workspace) {
  const { Service, descriptor, readTurn, parseAssistantText } = PROVIDERS[provider];
  const bridge = { phase: "idle", latchedStage: null, heartbeat: null, waitMode: "standard", waitInfo: null, codexEffort: null };
  let onBridgeChange = () => {};
  const service = new Service(folder);
  const widget = new SessionTokenWidget(descriptor, {
    snapshot: () => bridge,
    onChange: (listener) => ((onBridgeChange = listener), { dispose() {} }),
  });
  const item = standIn.statusBarItems.at(-1);
  const toasts = [];
  const events = new EventHub();
  events.on("session.responseComplete", (toast) => toasts.push(toast));
  service.subscribe((state) => widget.update(state));
  detectResponseComplete({
    provider,
    displayName: descriptor.provider,
    tokenService: service,
    readTail,
    parseAssistantText,
    completedTurnAt: (tail) => readTurn(tail).completedAt,
    shouldParsePreview: () => true,
    events,
  });
  t.after(() => {
    widget.dispose();
    service.dispose();
  });
  return {
    service,
    item,
    toasts,
    /** What the next look finds: the session followed, whether it waits, and what's shown of it. */
    look() {
      service.poll();
      const { status, session } = service.getState();
      return {
        status,
        id: session?.sessionId ?? null,
        tokens: status === "ok" ? session.contextUsed : null,
        open: session?.openSessions?.total ?? null,
        source: session?.source ?? null,
        path: basename(service.getActiveTranscriptPath() ?? ""),
        session,
      };
    },
    tooltip: () => (typeof item.tooltip === "string" ? item.tooltip : item.tooltip.value),
    moveBridge(change) {
      Object.assign(bridge, change);
      onBridgeChange();
    },
  };
}
