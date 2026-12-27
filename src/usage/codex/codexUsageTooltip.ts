import type * as vscode from "vscode";
import { buildUsageTooltip } from "../widget/usageTooltip";
import { CODEX, codexPlanName } from "./codexBrand";
import type { CodexUsage } from "./codexUsage";
import { codexUsageRows } from "./codexUsageRows";

/** Every limit the account has, and its credits. */
export function buildCodexUsageTooltip(usage: CodexUsage, fetchedAt: number): vscode.MarkdownString {
  const { credits } = usage;
  const balance = credits?.unlimited ? "Unlimited" : `$${credits?.balance ?? "0"}`;
  return buildUsageTooltip({
    brand: CODEX,
    plan: codexPlanName(usage.plan_type),
    limits: codexUsageRows(usage),
    footer: credits?.unlimited || credits?.has_credits ? `Credits: ${balance}` : undefined,
    fetchedAt,
  });
}
