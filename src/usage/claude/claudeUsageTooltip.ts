import type * as vscode from "vscode";
import { resetLine } from "../widget/resetLine";
import { buildUsageTooltip, type TooltipLimit } from "../widget/usageTooltip";
import { CLAUDE, claudePlanName } from "./claudeBrand";
import { modelLimits, type ClaudeLimit, type ClaudeUsage } from "./claudeUsage";
import { readClaudePlan } from "./credentials";

/** Every limit the account has, those for a single model last. */
export function buildClaudeUsageTooltip(usage: ClaudeUsage, fetchedAt: number): vscode.MarkdownString {
  const models = modelLimits(usage).map(({ model, limit }) => row(`Weekly limit (${model})`, limit));
  const limits = [row("Current session (5hr)", usage.five_hour), row("Weekly limits", usage.seven_day), ...models];
  return buildUsageTooltip({
    brand: CLAUDE,
    plan: claudePlanName(readClaudePlan()),
    limits: limits.filter((limit) => limit !== null),
    fetchedAt,
  });
}

function row(title: string, limit: ClaudeLimit | null): TooltipLimit | null {
  if (limit === null) return null;
  const resetsAt = Date.parse(limit.resets_at ?? "");
  const withoutTime = limit.utilization === 0 ? "Starts with your next message" : "Resets unknown";
  return { title, usedPct: claudeUsedPct(limit), note: Number.isNaN(resetsAt) ? withoutTime : resetLine(resetsAt) };
}

export function claudeUsedPct({ utilization }: ClaudeLimit): number {
  return Math.floor(utilization);
}
