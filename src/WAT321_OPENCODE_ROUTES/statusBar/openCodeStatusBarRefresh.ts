import type * as vscode from "vscode";
import { readOpenCodeDispatchHeartbeat } from "../../shared/bridge/openCodeDispatchHeartbeat";
import { readOpenCodeRoutesConfigSnapshot } from "../../shared/bridge/openCodeRoutesConfigSnapshot";
import { activeSessionOf, readAliases, sessionById } from "../../shared/bridge/sessionAliases";
import type { TpsThrottle } from "../../shared/ui/tpsThrottle";
import { activeInstanceFrom, targetForInstance } from "./openCodeStatusBarSources";
import { composeInFlightText, computeIdleSessionSuffix, idleSig } from "./openCodeStatusBarText";
import type { BridgeSessionTokensPoller } from "./sessionTokensPoller";
import { buildOpenCodeRoutesTooltip } from "./tooltip";

/**
 * Stateful refresh for the OpenCode Routes status-bar item. Reads the
 * config, the dispatch heartbeat, and the session figures, composes
 * the text, and applies text and tooltip only when each changed. The
 * tooltip is built from its change signature alone, so a tick that
 * shows nothing new builds none.
 */

/** How often the hover's live generation line is refreshed. */
const LIVE_TOOLTIP_STEP_MS = 5_000;

export interface RefreshContext {
  item: vscode.StatusBarItem;
  sessionTokensPoller: BridgeSessionTokensPoller;
  tpsThrottle: TpsThrottle;
  /** What the item last showed, kept so a tick that changes nothing
   * assigns nothing. `lastInstanceId` spots a route switch. */
  state: {
    lastText?: string;
    lastTooltipSig?: string;
    lastInstanceId?: string;
  };
}

export function hideStatusBarItem(ctx: RefreshContext): void {
  if (ctx.state.lastText === undefined) return;
  ctx.item.hide();
  ctx.state.lastText = undefined;
  ctx.state.lastTooltipSig = undefined;
}

export function refreshStatusBarItem(ctx: RefreshContext): void {
  const { item, sessionTokensPoller, tpsThrottle, state } = ctx;

  const snap = readOpenCodeRoutesConfigSnapshot();
  if (!snap?.enabled || snap.instances.length === 0) {
    hideStatusBarItem(ctx);
    return;
  }

  // A dispatch in flight names its own route. Between dispatches the
  // last route used shows, then the active one. The reader hands back
  // only a heartbeat its writer is still refreshing.
  const liveHeartbeat = readOpenCodeDispatchHeartbeat();
  const liveInstance = liveHeartbeat
    ? snap.instances.find((i) => i.id === liveHeartbeat.instanceId) ?? null
    : null;
  const active = liveInstance ?? activeInstanceFrom(snap);
  if (!active) {
    hideStatusBarItem(ctx);
    return;
  }

  if (active.id !== state.lastInstanceId) {
    // A new route's first rate reading should show at once, not wait
    // out the previous route's throttle interval.
    tpsThrottle.reset();
    state.lastInstanceId = active.id;
  }

  const idleAlias = active.alias || active.id || "OpenCode";
  const retention = active.dataRetention;
  const serverIssue = snap.openCodeServerIssue;
  const idleIcon = active.kind === "local" ? "$(wat321-llama)" : "$(wat321-opencode)";

  // The figures and the title belong to the session a dispatch runs
  // in, which a caller can name apart from the active one. Between
  // dispatches they are the active session's. The status-bar text
  // leaves the S# out, and the tooltip names the session.
  const aliases = readAliases();
  const target = targetForInstance(active);
  const liveSessionId = liveHeartbeat?.sessionId ?? null;
  const shownAlias =
    liveSessionId === null
      ? aliases.activeAliases[target]
      : sessionById(aliases, liveSessionId)?.alias ?? null;
  const shownSessionId = liveSessionId ?? activeSessionOf(aliases, target)?.sessionId ?? null;
  const sessionTokens =
    shownSessionId === null ? null : sessionTokensPoller.figuresFor(shownSessionId);
  const sessionTokensSuffix = computeIdleSessionSuffix(sessionTokens);

  let text: string;
  let tooltipSig: string;
  let buildTooltip: () => vscode.MarkdownString;

  if (liveHeartbeat) {
    const startedMs = new Date(liveHeartbeat.startedAt).getTime();
    const live = composeInFlightText({
      heartbeat: liveHeartbeat,
      idleAlias,
      sessionTokens,
      sessionTokensSuffix,
      tpsThrottle,
      elapsedMs: Number.isFinite(startedMs) ? Date.now() - startedMs : 0,
    });
    text = live.text;
    // The generation line moves on every sample, so it steps the
    // signature on a slow clock and only once tokens are streaming.
    const generationStep =
      (liveHeartbeat.tokens ?? 0) > 0 ? Math.floor(Date.now() / LIVE_TOOLTIP_STEP_MS) : 0;
    tooltipSig = `live:${liveHeartbeat.requestId ?? ""}:${shownAlias ?? ""}:${sessionTokens?.contextUsed ?? 0}:${sessionTokens?.contextWindow ?? 0}:${sessionTokens?.autoCompactTokens ?? 0}:${generationStep}`;
    buildTooltip = () =>
      buildOpenCodeRoutesTooltip({
        hb: liveHeartbeat,
        catalogAlias: live.alias,
        catalogContextWindow: active.contextWindow ?? null,
        retention: liveHeartbeat.dataRetention ?? retention,
        serverIssue: "",
        sessionTokens,
        target,
        activeBridgeAlias: shownAlias,
      });
  } else {
    const badge = serverIssue.length > 0 ? " $(wat321-square-alert)" : "";
    text = `${idleIcon} ${idleAlias}${sessionTokensSuffix}${badge}`;
    tooltipSig = idleSig({ idleAlias, serverIssue, activeBridgeAlias: shownAlias, sessionTokens });
    buildTooltip = () =>
      buildOpenCodeRoutesTooltip({
        hb: null,
        catalogAlias: idleAlias,
        catalogContextWindow: active.contextWindow ?? null,
        retention,
        serverIssue,
        sessionTokens,
        target,
        activeBridgeAlias: shownAlias,
      });
  }

  if (text !== state.lastText) {
    item.text = text;
    state.lastText = text;
  }
  if (tooltipSig !== state.lastTooltipSig) {
    item.tooltip = buildTooltip();
    state.lastTooltipSig = tooltipSig;
  }
  item.show();
}
