import type * as vscode from "vscode";
import type { CodexEffortOverride } from "../../../engine/bridgeTypes";
import { claudeModelDisplayName } from "../../providers/claude/models";
import {
  getCodexModelInfo,
  isKnownCodexModel,
  isUnlistedCodexModel,
} from "../../providers/codex/models";
import { formatTokens } from "../tokenFormatters";
import type { ClaudeTurnInfo } from "./sessionTokenTypes";

/**
 * The model line of the session-token tooltip and the notes under it:
 * the model's name with its effort and context window, then for Codex a
 * warning when the running app-server does not list the model, a note
 * naming the successor of one being retired, or a note that Codex keeps
 * the model out of its own picker.
 */

interface ModelLineInput {
  provider: "Claude" | "Codex";
  modelId: string;
  contextWindowSize?: number;
  effort: string | null;
  codexEffort?: CodexEffortOverride;
  claudeTurnInfo?: ClaudeTurnInfo;
}

export function appendModelLines(md: vscode.MarkdownString, input: ModelLineInput): void {
  const { provider, modelId, contextWindowSize, effort, codexEffort, claudeTurnInfo } = input;
  // A Codex slug shows raw. It is what the user types in Codex, and a
  // prettified name would let an invalid one read as plausible.
  const modelName = provider === "Claude" ? claudeModelDisplayName(modelId) : modelId;
  const windowLabel = contextWindowSize
    ? ` (${formatTokens(contextWindowSize)} context)`
    : "";
  // Constraint: every `thread/resume` sends the stored slug, so one the
  // app-server does not list fails the next prompt. The badge shows
  // that before a dispatch. Claude ids are not checked, because Claude
  // Code keeps no catalog of installed models.
  const codexModelInvalid = provider === "Codex" && !isKnownCodexModel(modelId);
  const prefix = codexModelInvalid ? "⚠ " : "";
  const effortLabel = resolveEffortLabel(provider, modelId, effort, codexEffort, claudeTurnInfo);
  const effortSegment = effortLabel ? ` · ${effortLabel}` : "";
  md.appendMarkdown(`${prefix}Model: ${modelName}${effortSegment}${windowLabel}  \n`);
  if (codexModelInvalid) {
    md.appendMarkdown(
      `_Model not in your installed Codex's known set. The next prompt will fail - repair via the bridge menu._  \n`
    );
  }
  if (provider !== "Codex" || codexModelInvalid) return;
  // A model being retired still runs today, so this is a note and not
  // a warning.
  const codexUpgrade = getCodexModelInfo(modelId)?.upgrade ?? null;
  if (codexUpgrade !== null) {
    const successor =
      getCodexModelInfo(codexUpgrade.model)?.displayName ?? codexUpgrade.model;
    md.appendMarkdown(
      `_Codex is retiring this model and recommends ${successor}._  \n`
    );
  }
  // A hidden catalog entry or a slug the user pinned. The bridge knows
  // it, and Codex's own picker will not show it.
  if (isUnlistedCodexModel(modelId)) {
    md.appendMarkdown(`_Codex keeps this model out of its own picker._  \n`);
  }
}

/** The effort shown after the model name, or null with none to show.
 * The level the session file records wins, being the one fact about
 * this session. Before a Codex session records a turn, the bridge
 * session's pinned effort shows, then the model's default. A Claude
 * session with no recorded level shows "Thinking" when recent turns
 * held thinking blocks. */
function resolveEffortLabel(
  provider: "Claude" | "Codex",
  modelId: string,
  effort: string | null,
  codexEffort: CodexEffortOverride | undefined,
  claudeTurnInfo: ClaudeTurnInfo | undefined
): string | null {
  const effective =
    effort ??
    (provider === "Codex"
      ? codexEffort ?? getCodexModelInfo(modelId)?.defaultEffort ?? null
      : null);
  if (effective !== null) {
    return effective.charAt(0).toUpperCase() + effective.slice(1);
  }
  if (provider === "Claude" && claudeTurnInfo?.hasThinkingRecent === true) {
    return "Thinking";
  }
  return null;
}
