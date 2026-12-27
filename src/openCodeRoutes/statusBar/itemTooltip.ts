import * as vscode from "vscode";
import { openWorkspaceId } from "../../engine/openWorkspace";
import { readServerSettings, sessionDisplayName } from "../../shared/bridge/serverSettings";
import { targetOf } from "../../shared/bridge/routesConfig";
import { titleLines } from "../../shared/ui/sessionTitleWrap";
import { formatPct, formatTokens, makeTokenBar } from "../../shared/ui/tokenFormatters";
import { showsSpeed, type ShownRoute } from "./itemText";

const FOLDER_ICON = "\u{1F4C1}";
const CLAMP_ICON = "\u{1F5DC}\u{FE0F}";

/** The hover text, laid out like the ones of Claude's and Codex's session tokens. */
export function itemTooltip({ route, call, serverIssue, alias, figures }: ShownRoute): vscode.MarkdownString {
  const text = new vscode.MarkdownString();
  text.supportThemeIcons = true;
  const target = targetOf(route);
  text.appendMarkdown(`**${target === "local" ? "Local LLM" : "OpenCode"} session token context**  \n`);
  if (alias !== null) {
    for (const line of titleLines(sessionDisplayName(openWorkspaceId(), target, alias))) text.appendMarkdown(`${line}  \n`);
  }
  const window = figures?.window ?? route.contextWindow ?? null;
  const model = figures?.loadedModel ?? (call?.alias || route.alias);
  text.appendMarkdown(`Model: ${model}${window ? ` (${formatTokens(window)} context)` : ""}  \n`);
  if (serverIssue !== "") {
    // As text and not as Markdown, since it can quote what the CLI said.
    text.appendMarkdown("\n").appendText(serverIssue).appendMarkdown("\n");
  }
  if (figures !== null) {
    const { projectName } = readServerSettings(openWorkspaceId());
    text.appendMarkdown(`\n${FOLDER_ICON} ${projectName} ${formatTokens(figures.used)}${window ? ` / ${formatTokens(window)}\n` : ""}\n`);
    if (window) {
      const pct = Math.min(100, Math.round((figures.used / window) * 100));
      text.appendMarkdown(`${makeTokenBar(pct)} ${formatPct(pct)} used\n`);
    }
  }
  if (call !== null && call.tokens > 0) {
    text.appendMarkdown(`\nGeneration: ${call.tokens} tokens${showsSpeed() ? ` at ${call.tokensPerSec} tok/s` : ""}\n`);
  }
  if (route.dataRetention === "retained") text.appendMarkdown("\nRETENTION: Prompts may be used to train model\n");
  if (figures?.autoCompactAt) text.appendMarkdown(`\n${CLAMP_ICON} Auto-Compact at ~${formatTokens(figures.autoCompactAt)}\n`);
  return text;
}
