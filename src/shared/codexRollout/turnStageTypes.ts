import type { BridgeStage } from "../../engine/bridgeTypes";

/**
 * What a Codex rollout tail says about the turn in progress. The Codex
 * session-token service reads it for the tooltip, and the bridge reads
 * it to follow a turn it dispatched. Each reads its own rollout tail
 * and hands it to the stage parser.
 */

/** One step of Codex's `update_plan` call. */
export interface PlanStep {
  step: string;
  status: "pending" | "in_progress" | "completed";
}

/** The latest `update_plan` call. Codex plans this way when a task
 * warrants several steps, and a short ask has none. */
export interface PlanState {
  steps: readonly PlanStep[];
  /** The first step in progress, or -1 when none is. */
  currentIndex: number;
  totalSteps: number;
}

/** One tool call in the rollout, paired with its
 * `function_call_output` by `callId` once it completes. */
export interface ToolCall {
  name: string;
  callId: string;
  /** ISO timestamp of the rollout entry. */
  timestamp: string;
  /** The first 200 characters of the arguments, for display. */
  argumentsPreview: string;
  /** True once the matching output was seen. */
  completed: boolean;
}

/** What the tooltip shows for a turn, rendered from a `StageInfo`. */
export interface StageDisplay {
  /** The stage as N/5. It never goes back. */
  fraction: string;
  /** A short label. At stage 3 it names the active tool or reasoning. */
  label: string;
  /** One plan step: the one in progress, else the next unfinished one,
   * else the last. Null with no plan. */
  planLine: string | null;
  /** The active tool and the elapsed time. Null with no tool in flight. */
  toolLine: string | null;
}

/** The turn in progress, read from one pass over a tail. A field with
 * no signal in the tail is null or 0. */
export interface StageInfo {
  stage: BridgeStage;
  /** Null until Codex calls `update_plan`. */
  plan: PlanState | null;
  /** The newest tool call that has not completed, or null. */
  activeTool: ToolCall | null;
  /** Tool calls since `task_started`. */
  toolCallCount: number;
  /** The four counts of the latest `token_count.info.last_token_usage`. */
  reasoningTokens: number;
  outputTokens: number;
  cachedInputTokens: number;
  inputTokens: number;
  /** Milliseconds since `task_started`, 0 at the first stage. */
  elapsedMs: number;
}
