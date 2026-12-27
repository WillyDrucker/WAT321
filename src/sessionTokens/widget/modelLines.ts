import type { CodexEffortOverride } from "../../engine/bridgeTypes";
import { getCodexModelInfo, isKnownCodexModel, isUnlistedCodexModel } from "../../shared/providers/codex/models";
import { formatTokens } from "../../shared/ui/tokenFormatters";
import { claudeModelDisplayName } from "../claude/models";
import type { FollowedSession } from "../sessionTokenState";

/** The session's model with its effort and context, and for Codex what the user should know of it. */
export function modelLines(session: FollowedSession, pinnedEffort: CodexEffortOverride): string[] {
  const { modelId, contextWindow, effort, claudeTurn } = session;
  if (modelId === "") return [];
  const context = ` (${formatTokens(contextWindow)} context)`;
  if (claudeTurn !== undefined) {
    const level = effort ?? (claudeTurn.isThinking ? "thinking" : null);
    return [`Model: ${claudeModelDisplayName(modelId)}${effortText(level)}${context}`];
  }

  // Before a first turn the file names no effort, and then it's the one the bridge is set to.
  const model = getCodexModelInfo(modelId);
  const line = `Model: ${modelId}${effortText(effort ?? pinnedEffort ?? model?.defaultEffort ?? null)}${context}`;
  // Codex sends the session's model with each prompt, so one it doesn't have fails the next.
  if (!isKnownCodexModel(modelId)) {
    return [`⚠ ${line}`, "_Model not in your installed Codex's known set. The next prompt will fail - repair via the bridge menu._"];
  }
  const lines = [line];
  const successor = model?.upgrade?.model;
  if (successor !== undefined) {
    lines.push(`_Codex is retiring this model and recommends ${getCodexModelInfo(successor)?.displayName ?? successor}._`);
  }
  if (isUnlistedCodexModel(modelId)) lines.push("_Codex keeps this model out of its own picker._");
  return lines;
}

function effortText(level: string | null): string {
  return level === null ? "" : ` · ${level.charAt(0).toUpperCase()}${level.slice(1)}`;
}
