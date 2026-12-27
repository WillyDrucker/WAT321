import { BRIDGE_STAGE_ORDER } from "../../engine/bridgeTypes";
import type { PlanStep, TurnProgress } from "../../shared/codexSessions/turnProgress";
import { formatTokens } from "../../shared/ui/tokenFormatters";

const STEP_CHARS = 80;

/** What Codex does for the bridge right now, for the tooltip. In Codex itself the user would see it. */
export function codexTurnLines(turn: TurnProgress): string[] {
  const { stage, plan, activeTool, toolCalls, reasoningTokens, outputTokens } = turn;
  const lines = [`Codex: ${BRIDGE_STAGE_ORDER.indexOf(stage) + 1}/${BRIDGE_STAGE_ORDER.length} ${labelOf(turn)}`];
  if (plan.length > 0) lines.push(planLine(plan));
  if (activeTool !== null) lines.push(`Tool: ${activeTool} (${formatElapsed(turn.elapsedMs)} elapsed)`);
  if (toolCalls > 0) lines.push(`${toolCalls} tool call${toolCalls === 1 ? "" : "s"} this turn`);
  if (reasoningTokens > 0 || outputTokens > 0) {
    lines.push(`Thinking ${formatTokens(reasoningTokens)}, output ${formatTokens(outputTokens)} (last turn)`);
  }
  return lines;
}

/** Codex's names for its tools, and what they do. */
const TOOL_LABELS: Record<string, string> = {
  update_plan: "Planning",
  shell_command: "Researching",
  exec: "Researching",
  exec_command: "Researching",
  apply_patch: "Editing",
  web_search: "Searching",
  read_file: "Reading",
  wait: "Waiting",
};

function labelOf({ stage, activeTool, reasoningTokens }: TurnProgress): string {
  switch (stage) {
    case "dispatched":
      return "Sending";
    case "received":
      return "Received";
    case "writing":
      return "Writing";
    case "complete":
      return "Complete";
    case "working":
      if (activeTool !== null) return TOOL_LABELS[activeTool] ?? `Using ${activeTool.replace(/_/g, " ")}`;
      return reasoningTokens > 0 ? "Thinking" : "Working";
  }
}

/** Names the step Codex is at, or else the next one, or the last when all are done. */
function planLine(plan: readonly PlanStep[]): string {
  const running = plan.findIndex(({ status }) => status === "in_progress");
  const next = plan.findIndex(({ status }) => status === "pending");
  const at = running !== -1 ? running : next !== -1 ? next : plan.length - 1;
  const { text } = plan[at];
  const short = text.length > STEP_CHARS ? `${text.slice(0, STEP_CHARS - 3)}...` : text;
  return `Plan: step ${at + 1} of ${plan.length}${short === "" ? "" : ` - ${short}`}`;
}

/** `850ms`, or minutes and seconds. */
function formatElapsed(ms: number): string {
  if (ms < 1000) return `${ms}ms`;
  const seconds = Math.floor(ms / 1000);
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}
