import type { PlanState, StageDisplay, StageInfo, ToolCall } from "./turnStageTypes";
import type { BridgeStage } from "../../engine/bridgeTypes";

/**
 * The display strings of a bridge turn's five stages, pure over the
 * `StageInfo` the stage parser builds. Kept apart from the parser so
 * that stays a single one-pass walk.
 */

export function renderStageDisplay(info: StageInfo): StageDisplay {
  const fractionByStage: Record<BridgeStage, string> = {
    dispatched: "1/5",
    received: "2/5",
    working: "3/5",
    writing: "4/5",
    complete: "5/5",
  };
  const fraction = fractionByStage[info.stage];

  let label: string;
  switch (info.stage) {
    case "dispatched":
      label = "Sending";
      break;
    case "received":
      label = "Received";
      break;
    case "working":
      label = labelForWorking(info);
      break;
    case "writing":
      label = "Writing";
      break;
    case "complete":
      label = "Complete";
      break;
  }

  const planLine = renderPlanLine(info.plan);
  const toolLine = renderToolLine(info.activeTool, info.elapsedMs);

  return { fraction, label, planLine, toolLine };
}

/** The label of the working stage. An active tool names it, ahead of
 * reasoning, which is often mixed in with the tool's preparation. */
function labelForWorking(info: StageInfo): string {
  const tool = info.activeTool;
  if (tool) {
    switch (tool.name) {
      case "update_plan":
        return "Planning";
      case "shell_command":
        return "Researching";
      case "web_search":
      case "web_search_call":
        return "Searching";
      case "read_file":
        return "Reading";
      default: {
        const short =
          tool.name.length > 0
            ? tool.name.replace(/_call$/, "").replace(/_/g, " ")
            : "tool";
        return `Using ${short}`;
      }
    }
  }
  if (info.reasoningTokens > 0) return "Thinking";
  return "Working";
}

function renderPlanLine(plan: PlanState | null): string | null {
  if (!plan || plan.totalSteps === 0) return null;
  const index = planStepIndex(plan);
  const head = `Plan: step ${index + 1} of ${plan.totalSteps}`;
  const text = plan.steps[index]?.step ?? "";
  return text ? `${head} - ${truncate(text, 80)}` : head;
}

/** The step the plan line names, so its number and its text always
 * describe the same step: the one in progress, else the first
 * unfinished one before work starts, else the last once all are done. */
function planStepIndex(plan: PlanState): number {
  if (plan.currentIndex >= 0) return plan.currentIndex;
  const open = plan.steps.findIndex((s) => s.status !== "completed");
  return open >= 0 ? open : plan.totalSteps - 1;
}

function renderToolLine(tool: ToolCall | null, elapsedMs: number): string | null {
  if (!tool) return null;
  const elapsedLabel = formatElapsed(elapsedMs);
  return `Tool: ${tool.name} (${elapsedLabel} elapsed)`;
}

function truncate(s: string, max: number): string {
  if (s.length <= max) return s;
  return `${s.slice(0, max - 3)}...`;
}

/** Milliseconds under one second, then minutes and seconds. */
function formatElapsed(ms: number): string {
  if (ms < 1000) return `${ms}ms`;
  const s = Math.floor(ms / 1000);
  const m = Math.floor(s / 60);
  const r = s % 60;
  return `${m}:${r.toString().padStart(2, "0")}`;
}
