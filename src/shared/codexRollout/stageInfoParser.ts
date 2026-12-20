import { extractCurrentTurn } from "./rolloutTurnSlice";
import {
  advanceStage,
  argumentsPreview,
  getPayloadField,
  getPayloadType,
  iterParsedEntries,
  parseIsoMs,
  parsePlanArguments,
  splitLines,
} from "./rolloutEntry";
import type { PlanState, StageInfo, ToolCall } from "./turnStageTypes";
import type { BridgeStage } from "../../engine/bridgeTypes";

/**
 * One pass over a Codex rollout tail that builds the turn's
 * `StageInfo`: stage, elapsed time, plan, active tool, and token split.
 * Constraint: it reads the most recent turn only. A long rollout holds
 * many turns, and read whole it would mix them into every field and
 * leave the stage at `complete` for good.
 */

/** How many reasoning entries after the last tool result mark the
 * turn as writing. Codex typically reasons for 10 to 30 seconds
 * between its last tool and the final answer, so a run of reasoning
 * with no new tool call is a reliable sign of the wrap-up. */
const POST_TOOL_REASONING_THRESHOLD = 2;

export function parseStageInfo(tail: string): StageInfo {
  const scoped = extractCurrentTurn(tail);
  const lines = splitLines(scoped);

  let stage: BridgeStage = "dispatched";
  let taskStartedAt: number | null = null;
  let plan: PlanState | null = null;
  let toolCallCount = 0;
  let activeTool: ToolCall | null = null;
  let reasoningTokens = 0;
  let outputTokens = 0;
  let cachedInputTokens = 0;
  let inputTokens = 0;
  const tryAdvance = (target: BridgeStage): void => {
    stage = advanceStage(stage, target);
  };

  const pendingByCallId = new Map<string, ToolCall>();
  let functionCallOutputsSeen = 0;
  let reasoningSinceLastTool = 0;

  for (const entry of iterParsedEntries(lines)) {
    const { timestamp } = entry;
    const payloadType = getPayloadType(entry);

    if (entry.type === "event_msg" && payloadType === "task_started") {
      if (taskStartedAt === null) taskStartedAt = parseIsoMs(timestamp);
      tryAdvance("received");
      continue;
    }

    if (entry.type === "event_msg" && payloadType === "task_complete") {
      tryAdvance("complete");
      continue;
    }

    // An `agent_message` with phase `final_answer` is the signal for
    // the writing stage. Constraint: an assistant `message` response
    // item is not one. Codex writes several commentary messages in a
    // tool-heavy turn, and counting them reached "writing" about a
    // quarter of the way through and held it there.
    if (entry.type === "event_msg" && payloadType === "agent_message") {
      const phase = getPayloadField<string>(entry, "phase") ?? null;
      if (phase === "final_answer") tryAdvance("writing");
      continue;
    }

    if (entry.type === "response_item" && payloadType === "function_call") {
      toolCallCount++;
      tryAdvance("working");
      // A new tool call means tools are in use again, not a wrap-up.
      reasoningSinceLastTool = 0;
      const name = getPayloadField<string>(entry, "name") ?? "";
      const callId = getPayloadField<string>(entry, "call_id") ?? "";
      const argsRaw = getPayloadField<unknown>(entry, "arguments");
      const tool: ToolCall = {
        name,
        callId,
        timestamp,
        argumentsPreview: argumentsPreview(argsRaw),
        completed: false,
      };
      if (callId) pendingByCallId.set(callId, tool);
      activeTool = tool;

      if (name === "update_plan") {
        const parsedPlan = parsePlanArguments(argsRaw);
        if (parsedPlan !== null) plan = parsedPlan;
      }
      continue;
    }

    // Constraint: a web search is a `web_search_call` item and not a
    // `function_call`. It carries its own `status`, and no
    // `function_call_output` follows it, so it is counted here.
    if (
      entry.type === "response_item" &&
      payloadType === "web_search_call"
    ) {
      toolCallCount++;
      tryAdvance("working");
      reasoningSinceLastTool = 0;
      const status = getPayloadField<string>(entry, "status") ?? "";
      const callId =
        getPayloadField<string>(entry, "id") ?? `ws_${toolCallCount}`;
      const argsRaw = getPayloadField<unknown>(entry, "action");
      const tool: ToolCall = {
        name: "web_search_call",
        callId,
        timestamp,
        argumentsPreview: argumentsPreview(argsRaw),
        completed: status === "completed",
      };
      if (status === "completed") {
        // Done already: it counts as a tool result, and nothing is
        // left pending.
        functionCallOutputsSeen++;
      } else {
        pendingByCallId.set(callId, tool);
        activeTool = tool;
      }
      continue;
    }

    if (
      entry.type === "response_item" &&
      payloadType === "function_call_output"
    ) {
      functionCallOutputsSeen++;
      const callId = getPayloadField<string>(entry, "call_id") ?? "";
      if (callId) {
        const pending = pendingByCallId.get(callId);
        if (pending) {
          pending.completed = true;
          pendingByCallId.delete(callId);
          if (activeTool?.callId === callId) activeTool = null;
        }
      }
      continue;
    }

    if (entry.type === "response_item" && payloadType === "reasoning") {
      // Reasoning before any tool belongs to the received stage, and
      // the working stage is kept for tool use. Reasoning after the
      // last tool result is the wrap-up, which moves to writing.
      if (functionCallOutputsSeen > 0) {
        reasoningSinceLastTool++;
        if (reasoningSinceLastTool >= POST_TOOL_REASONING_THRESHOLD) {
          tryAdvance("writing");
        }
      }
      continue;
    }

    if (entry.type === "event_msg" && payloadType === "token_count") {
      const info = getPayloadField<Record<string, unknown>>(entry, "info");
      const last = info?.last_token_usage as
        | Record<string, unknown>
        | undefined;
      if (last) {
        reasoningTokens =
          typeof last.reasoning_output_tokens === "number"
            ? last.reasoning_output_tokens
            : reasoningTokens;
        outputTokens =
          typeof last.output_tokens === "number"
            ? last.output_tokens
            : outputTokens;
        cachedInputTokens =
          typeof last.cached_input_tokens === "number"
            ? last.cached_input_tokens
            : cachedInputTokens;
        inputTokens =
          typeof last.input_tokens === "number"
            ? last.input_tokens
            : inputTokens;
      }
    }
  }

  const elapsedMs =
    taskStartedAt !== null ? Math.max(0, Date.now() - taskStartedAt) : 0;

  return {
    stage,
    plan,
    activeTool,
    toolCallCount,
    reasoningTokens,
    outputTokens,
    cachedInputTokens,
    inputTokens,
    elapsedMs,
  };
}
