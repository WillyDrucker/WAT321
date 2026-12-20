import * as vscode from "vscode";
import type { CodexEffortOverride } from "../../../engine/bridgeTypes";
import { formatRelativeTime } from "../../../engine/durationFormat";
import { renderStageDisplay } from "../../codexRollout/stageDisplayRender";
import { isTurnInFlight } from "../../turnState";
import { formatPct, formatTokens, makeTokenBar, percentOfCeiling } from "../tokenFormatters";
import { wrapAndTruncateTitle } from "./sessionTitleWrap";
import { appendModelLines } from "./sessionTokenModelLine";
import type { SessionTokenRenderData } from "./sessionTokenTypes";

/**
 * The session-token tooltip both providers share: the session's title
 * and model, the token count against the ceiling with its bar, the
 * provider's own extras, and where auto-compact fires. One builder, so
 * the two tooltips stay consistent.
 */

const FOLDER = "\u{1F4C1}";
const CLAMP = "\u{1F5DC}\u{FE0F}";

interface SessionTokenTooltipInput {
  provider: "Claude" | "Codex";
  data: SessionTokenRenderData;
  /** Codex only: the bridge session's pinned effort, shown until the
   * session file records a turn of its own. */
  codexEffort: CodexEffortOverride;
  /** True while the bridge drives this session. It gates the Codex
   * mid-turn lines, which a standalone Codex CLI already shows itself. */
  bridgeActive: boolean;
  /** Claude only: the wait budget of the blocking bridge call in
   * seconds, or null when none blocks. */
  bridgeWaitTimeoutSec: number | null;
  /** Claude only: `adaptive` has a ceiling but no fixed budget to count
   * down, so its line names no number of seconds. */
  bridgeWaitMode: "sync" | "adaptive";
}

export function buildSessionTokenTooltip(
  input: SessionTokenTooltipInput
): vscode.MarkdownString {
  const { provider, data, codexEffort, bridgeActive, bridgeWaitTimeoutSec, bridgeWaitMode } = input;
  const pctUsed = percentOfCeiling(data.contextUsed, data.ceiling, data.baselineTokens);
  const title = wrapAndTruncateTitle(data.sessionTitle);

  const md = new vscode.MarkdownString();
  md.isTrusted = false;
  md.supportHtml = false;
  md.appendMarkdown(`**${provider} session token context**  \n`);
  if (title) {
    // Two spaces and a newline make a hard break, so the wrapped
    // second line of a long title sits on a row of its own.
    md.appendMarkdown(`"${title.replace(/\n/g, '"  \n"')}"  \n`);
  }
  if (data.modelId) {
    appendModelLines(md, {
      provider,
      modelId: data.modelId,
      contextWindowSize: data.contextWindowSize,
      effort: data.effort,
      codexEffort,
      claudeTurnInfo: data.claudeTurnInfo,
    });
  }
  if (typeof data.lastActiveAt === "number") {
    md.appendMarkdown(`Last active: ${formatRelativeTime(data.lastActiveAt)}  \n`);
  }
  // With several sessions open in the workspace, say that this widget
  // follows one of them.
  const { total, inProgress } = data.workspaceSessionInventory;
  if (total > 1) {
    const inProgressSuffix = inProgress > 0 ? ` (${inProgress} in progress)` : "";
    md.appendMarkdown(`Watching 1 of ${total} ${provider} sessions${inProgressSuffix}  \n`);
  }
  md.appendMarkdown(
    `${FOLDER} ${data.label} ${formatTokens(data.contextUsed)} / ${formatTokens(data.ceiling)}\n\n`
  );
  md.appendMarkdown(`${makeTokenBar(pctUsed)} ${formatPct(pctUsed)} used\n\n`);

  // Constraint: an adaptive wait shows no countdown. It runs for as
  // long as the turn keeps making progress, and its hard ceiling read
  // as a deadline would mislead.
  if (provider === "Claude" && bridgeWaitTimeoutSec !== null) {
    md.appendMarkdown(
      bridgeWaitMode === "adaptive"
        ? `Adaptive wait on Codex (extends while making progress)\n\n`
        : `Waiting on Codex: ${bridgeWaitTimeoutSec} seconds\n\n`
    );
  }

  const stageInfo = data.stageInfo;
  const turnActive = isTurnInFlight(data.turnState);
  if (provider === "Codex" && stageInfo && bridgeActive && turnActive) {
    const display = renderStageDisplay(stageInfo);
    const lines: string[] = [`Codex: ${display.fraction} ${display.label}`];
    if (display.planLine) lines.push(display.planLine);
    if (display.toolLine) lines.push(display.toolLine);
    if (stageInfo.toolCallCount > 0) {
      lines.push(
        `${stageInfo.toolCallCount} tool call${stageInfo.toolCallCount === 1 ? "" : "s"} this turn`
      );
    }
    if (stageInfo.reasoningTokens > 0 || stageInfo.outputTokens > 0) {
      lines.push(
        `Thinking ${formatTokens(stageInfo.reasoningTokens)}, output ${formatTokens(stageInfo.outputTokens)} (last turn)`
      );
    }
    md.appendMarkdown(`\n\n${lines.join("  \n")}`);
  }

  const cacheEvent = provider === "Claude" ? data.claudeTurnInfo?.mostRecentCacheEvent : null;
  if (cacheEvent) {
    md.appendMarkdown(`\n\nMost recent cache event: ${cacheEvent.description}`);
  }

  // The fire point is approximate, which the `~` says.
  md.appendMarkdown(
    `\n\n${CLAMP} Auto-Compact at ~${formatTokens(data.autoCompactEffectiveTokens)}`
  );
  return md;
}
