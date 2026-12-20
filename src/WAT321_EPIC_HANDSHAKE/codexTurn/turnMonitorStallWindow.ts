import type { StageInfo } from "../../shared/codexRollout/turnStageTypes";
import type { RpcProgressKind } from "./turnMonitorOptions";

/**
 * How long a turn may stay silent before it counts as stalled: a window
 * per running tool, and the sleep Codex announces. A shell command or a
 * reasoning stretch writes nothing for minutes, so each gets a longer
 * window than a quick tool, where a real stall should still show fast.
 */

const SHELL_COMMAND_WINDOW_MS = 180_000;
const REASONING_ONLY_WINDOW_MS = 180_000;
const WEB_SEARCH_WINDOW_MS = 120_000;
const QUICK_TOOL_WINDOW_MS = 60_000;
/** No tool running and no reasoning under way. */
const IDLE_WINDOW_MS = 60_000;
const UNKNOWN_TOOL_WINDOW_MS = 90_000;

/** How long Codex says it will sleep, read from an `item/started`
 * notification, or null when the item is not a sleep. A sleeping turn
 * writes nothing until it wakes, so the monitor adds the announced
 * length to its stall window instead of calling the silence a hang. */
export function announcedSleepMs(params: unknown): number | null {
  const ms = sleepItem(params)?.durationMs;
  return typeof ms === "number" && Number.isFinite(ms) && ms > 0 ? ms : null;
}

/** The progress kind an `item/completed` notification reports. */
export function completedItemKind(params: unknown): RpcProgressKind {
  return sleepItem(params) ? "sleep-completed" : "item-completed";
}

function sleepItem(params: unknown): { durationMs?: unknown } | null {
  const item = (params as { item?: { type?: unknown; durationMs?: unknown } } | null)?.item;
  return item?.type === "sleep" ? item : null;
}

/** The stall window for what the rollout last showed, never below
 * `floorMs`. */
export function stallWindowFor(lastInfo: StageInfo | null, floorMs: number): number {
  return Math.max(toolWindow(lastInfo), floorMs);
}

function toolWindow(lastInfo: StageInfo | null): number {
  const tool = lastInfo?.activeTool?.name;
  if (!tool) {
    // A reasoning-only stretch runs long with no tool call to show for it.
    return lastInfo && lastInfo.reasoningTokens > 0 ? REASONING_ONLY_WINDOW_MS : IDLE_WINDOW_MS;
  }
  switch (tool) {
    case "shell_command":
      return SHELL_COMMAND_WINDOW_MS;
    case "web_search":
    case "web_search_call":
      return WEB_SEARCH_WINDOW_MS;
    case "update_plan":
    case "read_file":
      return QUICK_TOOL_WINDOW_MS;
    default:
      return UNKNOWN_TOOL_WINDOW_MS;
  }
}
