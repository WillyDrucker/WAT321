import * as vscode from "vscode";
import type { BridgeStageSnapshot } from "../../engine/bridgeTypes";
import { titleLines } from "../../shared/ui/sessionTitleWrap";
import { formatPct, formatTokens, makeTokenBar, percentOfCeiling } from "../../shared/ui/tokenFormatters";
import { isTurnInFlight } from "../service/turnState";
import type { FollowedSession } from "../sessionTokenState";
import { codexTurnLines } from "./codexTurnLines";
import { modelLines } from "./modelLines";

/** A line break within a paragraph. */
const BREAK = "  \n";

/** The tooltip of both session items. The bridge has a part in it while a prompt runs. */
export function buildSessionTokenTooltip(
  provider: "Claude" | "Codex",
  session: FollowedSession,
  bridge: BridgeStageSnapshot
): vscode.MarkdownString {
  const { sessionTitle, label, contextUsed, ceiling, baseline, openSessions, claudeTurn, codexTurn } = session;
  const pct = percentOfCeiling(contextUsed, ceiling, baseline);
  const head = [`**${provider} session token context**`];
  head.push(...titleLines(sessionTitle));
  head.push(...modelLines(session, bridge.codexEffort));
  if (session.source === "lastKnown") head.push(`Last active: ${formatMoment(session.lastActiveAt)}`);
  if (openSessions.total > 1) {
    const inProgress = openSessions.inProgress > 0 ? ` (${openSessions.inProgress} in progress)` : "";
    head.push(`Watching 1 of ${openSessions.total} ${provider} sessions${inProgress}`);
  }
  head.push(`\u{1F4C1} ${label} ${formatTokens(contextUsed)} / ${formatTokens(ceiling)}`);

  const paragraphs = [head, [`${makeTokenBar(pct)} ${formatPct(pct)} used`]];
  if (claudeTurn !== undefined) {
    if (bridge.waitInfo !== null) paragraphs.push([waitLine(bridge.waitInfo)]);
    paragraphs.push([`Most recent cache event: ${claudeTurn.cacheEvent}`]);
  }
  if (codexTurn !== undefined && bridge.phase !== "idle" && isTurnInFlight(session.turnState)) {
    paragraphs.push(codexTurnLines(codexTurn));
  }
  paragraphs.push([`\u{1F5DC}\u{FE0F} Auto-Compact at ~${formatTokens(session.autoCompactAt)}`]);

  const tooltip = new vscode.MarkdownString();
  tooltip.appendMarkdown(paragraphs.map((lines) => lines.join(BREAK)).join("\n\n"));
  return tooltip;
}

/** An adaptive wait goes on for as long as Codex works, so it has no number to count down from. */
function waitLine({ mode, timeoutSec }: NonNullable<BridgeStageSnapshot["waitInfo"]>): string {
  return mode === "adaptive"
    ? "Adaptive wait on Codex (extends while making progress)"
    : `Waiting on Codex: ${timeoutSec} seconds`;
}

/** The time and no age, since nobody draws an idle item again, and "just now" would stand there for hours. */
function formatMoment(ms: number): string {
  return new Date(ms).toLocaleString([], { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
}
