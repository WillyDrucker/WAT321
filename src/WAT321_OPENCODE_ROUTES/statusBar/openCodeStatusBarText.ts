import * as vscode from "vscode";
import { SETTING } from "../../engine/settingsKeys";
import { formatPct } from "../../shared/ui/tokenFormatters";
import type { TpsThrottle } from "../../shared/ui/tpsThrottle";
import type { OpenCodeDispatchHeartbeat } from "../../shared/bridge/openCodeDispatchHeartbeat";
import { formatRouteTokens } from "./openCodeStatusBarSources";
import type { BridgeSessionTokens } from "./sessionTokensPoller";

/**
 * The text and change signatures of the OpenCode Routes status-bar
 * item. `openCodeStatusBarRefresh.ts` decides which state the widget
 * is in and applies the result, this file composes the strings.
 */

type SessionTokens = BridgeSessionTokens | null;

/** `tokens pct%` for the idle skin, shown only once the session has
 * real tokens: a brand-new session reads `0 0%`, technically correct
 * and useless. */
export function computeIdleSessionSuffix(sessionTokens: SessionTokens): string {
  if (sessionTokens && sessionTokens.contextUsed > 0) {
    return ` ${formatRouteTokens(sessionTokens.contextUsed)}${pctSuffix(sessionTokens, sessionTokens.contextUsed)}`;
  }
  return "";
}

/** ` pct%` of the context window for `used` tokens, or empty when the
 * route's window is unknown. */
function pctSuffix(sessionTokens: BridgeSessionTokens, used: number): string {
  if (sessionTokens.contextWindow === null || sessionTokens.contextWindow <= 0) return "";
  const pct = Math.min(100, Math.round((used / sessionTokens.contextWindow) * 100));
  return ` ${formatPct(pct)}`;
}

export function composeInFlightText(args: {
  heartbeat: OpenCodeDispatchHeartbeat;
  idleAlias: string;
  sessionTokens: SessionTokens;
  sessionTokensSuffix: string;
  tpsThrottle: TpsThrottle;
  elapsedMs: number;
}): { text: string; alias: string } {
  const { heartbeat, idleAlias, sessionTokens, sessionTokensSuffix, tpsThrottle, elapsedMs } = args;
  const elapsedSec = Math.max(0, Math.floor(elapsedMs / 1000));
  // Mirror Claude/Codex session-tokens widgets: $(comment) <->
  // $(comment-discussion-quote) at 1Hz so "in progress" reads
  // consistently across all four backends.
  const oneHz = Math.floor(Date.now() / 1000) % 2 === 0;
  const icon = oneHz ? "$(comment)" : "$(comment-discussion-quote)";
  const alias = heartbeat.alias || idleAlias;
  // The session figure only moves when a step finishes, so mid-turn
  // the heartbeat's live output count is projected on top of it for a
  // count that grows smoothly. Once the heartbeat clears, the poller's
  // next read settles the figure on the real total.
  const liveTokens = typeof heartbeat.tokens === "number" ? heartbeat.tokens : 0;
  const rawRate =
    typeof heartbeat.tokensPerSec === "number" ? heartbeat.tokensPerSec : 0;
  const throttledRate = tpsThrottle.next(rawRate) ?? 0;
  const tpsEnabled = vscode.workspace
    .getConfiguration("wat321")
    .get<boolean>(SETTING.enableTokensPerSecondCounters, false);
  const tpsLiveSuffix = tpsEnabled && throttledRate > 0 ? ` @ ${throttledRate}/s` : "";

  let projectedSuffix = sessionTokensSuffix;
  if (sessionTokens) {
    const projectedUsed = sessionTokens.contextUsed + liveTokens;
    // Brand-new session on its first heartbeat may have both
    // contextUsed and liveTokens at zero before the SSE tap delivers
    // its first sample. Keeping the idle suffix keeps the widget
    // showing motion instead of stalling on `0 0%`.
    if (projectedUsed > 0) {
      projectedSuffix = ` ${formatRouteTokens(projectedUsed)}${pctSuffix(sessionTokens, projectedUsed)}`;
    }
  }

  let stat: string;
  if (projectedSuffix.length > 0) {
    stat = `${projectedSuffix.trim()}${tpsLiveSuffix}`;
  } else if (liveTokens > 0) {
    stat = `${formatRouteTokens(liveTokens)}t${tpsLiveSuffix}`;
  } else {
    stat = `${elapsedSec}s`;
  }
  return { text: `${icon} ${alias} ${stat}`, alias };
}

/** Change signature for the idle tooltip, so the markdown rebuild
 * only runs when something it shows moved. */
export function idleSig(args: {
  idleAlias: string;
  serverIssue: string;
  activeBridgeAlias: string | null;
  sessionTokens: SessionTokens;
}): string {
  const { idleAlias, serverIssue, activeBridgeAlias, sessionTokens } = args;
  return `idle:${idleAlias}:${serverIssue}:${activeBridgeAlias ?? ""}:${sessionTokens?.contextUsed ?? 0}:${sessionTokens?.contextWindow ?? 0}:${sessionTokens?.autoCompactTokens ?? 0}:${sessionTokens?.modelDisplayName ?? ""}`;
}
