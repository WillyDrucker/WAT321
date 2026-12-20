import * as vscode from "vscode";
import { SETTING } from "../../engine/settingsKeys";
import { formatSessionDisplayName, readBridgeProjectName } from "../../shared/bridge/bridgeConfig";
import type { OpenCodeDispatchHeartbeat } from "../../shared/bridge/openCodeDispatchHeartbeat";
import type { SessionTarget } from "../../shared/bridge/sessionAliases";
import { wrapAndTruncateTitle } from "../../shared/ui/sessionTokens/sessionTitleWrap";
import { formatPct, formatTokens, makeTokenBar } from "../../shared/ui/tokenFormatters";
import type { BridgeSessionTokens } from "./sessionTokensPoller";

/**
 * Tooltip composition for the OpenCode Routes widget. Layout matches
 * the Claude / Codex session-token tooltips: bold provider header,
 * wrapped session title, model line, 📁 used/window block, bar,
 * (optional) in-flight generation line, RETENTION (cloud-routed
 * only), Auto-Compact pinned to the bottom.
 */

const FOLDER_ICON = "\u{1F4C1}";
const CLAMP_ICON = "\u{1F5DC}\u{FE0F}";
/** Provider header label that matches the Claude / Codex tooltip
 * vocabulary. Every cloud route renders "OpenCode session token
 * context", so the header stays the same whichever route is active. */
function providerHeaderLabel(target: SessionTarget): string {
  if (target === "local") return "Local LLM";
  return "OpenCode";
}

/** `Model: name (window context)` formatter. A local session shows the
 * model llama-server has loaded when it named one, anything else the
 * route's own name. Window suffix omitted when unknown. */
function formatModelLine(
  catalogAlias: string,
  contextWindow: number | null,
  localModelDisplayName: string | null
): string {
  const name = localModelDisplayName ?? catalogAlias;
  const windowSuffix =
    contextWindow !== null && contextWindow > 0
      ? ` (${formatTokens(contextWindow)} context)`
      : "";
  return `Model: ${name}${windowSuffix}`;
}

export function buildOpenCodeRoutesTooltip(opts: {
  hb: OpenCodeDispatchHeartbeat | null;
  catalogAlias: string;
  catalogContextWindow: number | null;
  retention: "local" | "retained" | undefined;
  /** Why the managed server is not available, empty when it is. */
  serverIssue: string;
  sessionTokens: BridgeSessionTokens | null;
  target: SessionTarget;
  activeBridgeAlias: string | null;
}): vscode.MarkdownString {
  const {
    hb,
    catalogAlias,
    catalogContextWindow,
    retention,
    serverIssue,
    sessionTokens,
    target,
    activeBridgeAlias,
  } = opts;
  const md = new vscode.MarkdownString();
  md.isTrusted = false;
  md.supportThemeIcons = true;

  // Header: provider service name, not the catalog alias.
  md.appendMarkdown(`**${providerHeaderLabel(target)} session token context**  \n`);

  // Wrapped session title in quotes, skipped entirely when no alias is
  // bound so no partial name renders. Two-line max with ellipsis on
  // overflow. Two trailing spaces + newline = MarkdownString hard
  // line break so wrap-line-2 lands on its own row.
  if (activeBridgeAlias) {
    const fullTitle = formatSessionDisplayName(target, activeBridgeAlias);
    const wrapped = wrapAndTruncateTitle(fullTitle).replace(/\n/g, '"  \n"');
    md.appendMarkdown(`"${wrapped}"  \n`);
  }

  // The session's own route window when its figures are in, else the
  // displayed route's.
  const window = sessionTokens?.contextWindow ?? catalogContextWindow;
  const modelLine = formatModelLine(
    catalogAlias,
    window,
    sessionTokens?.modelDisplayName ?? null
  );
  md.appendMarkdown(`${modelLine}  \n`);

  // Under the model line, so it is read before the figures. Appended
  // as text: it can quote the CLI's own version line.
  if (serverIssue.length > 0) {
    md.appendMarkdown("\n");
    md.appendText(serverIssue);
    md.appendMarkdown("\n");
  }

  // 📁 used / window block + bar. Skipped entirely when no
  // session-tokens snapshot exists yet (pre-first-turn sessions or
  // empty alias).
  if (sessionTokens) {
    const projectName = readBridgeProjectName();
    if (window !== null && window > 0) {
      const pct = Math.min(
        100,
        Math.round((sessionTokens.contextUsed / window) * 100)
      );
      md.appendMarkdown(
        `\n${FOLDER_ICON} ${projectName} ${formatTokens(sessionTokens.contextUsed)} / ${formatTokens(window)}\n\n`
      );
      md.appendMarkdown(`${makeTokenBar(pct)} ${formatPct(pct)} used\n`);
    } else {
      md.appendMarkdown(
        `\n${FOLDER_ICON} ${projectName} ${formatTokens(sessionTokens.contextUsed)}\n`
      );
    }
  }

  // In-flight generation line, once the backend has streamed tokens.
  if (hb && typeof hb.tokens === "number" && hb.tokens > 0) {
    const tpsEnabled = vscode.workspace
      .getConfiguration("wat321")
      .get<boolean>(SETTING.enableTokensPerSecondCounters, false);
    const rateSuffix = tpsEnabled ? ` at ${hb.tokensPerSec ?? 0} tok/s` : "";
    md.appendMarkdown(`\nGeneration: ${hb.tokens} tokens${rateSuffix}\n`);
  }

  // RETENTION above Auto-Compact for cloud-routed instances. Local
  // instances skip - their data does not leave the network.
  if (retention === "retained") {
    md.appendMarkdown(`\nRETENTION: Prompts may be used to train model\n`);
  }

  // Auto-Compact pinned to the bottom of every session-token tooltip.
  if (sessionTokens?.autoCompactTokens) {
    md.appendMarkdown(
      `\n${CLAMP_ICON} Auto-Compact at ~${formatTokens(sessionTokens.autoCompactTokens)}\n`
    );
  }
  return md;
}
