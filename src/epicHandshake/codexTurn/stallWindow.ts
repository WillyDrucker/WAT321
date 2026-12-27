import { isJsonObject, numberIn, objectIn } from "../../engine/json";
import type { TurnProgress } from "../../shared/codexSessions/turnProgress";

/** How long a turn can be silent before it counts as stuck. A command and a long thought write nothing for
 * minutes, and after a quick tool a real hang should show soon. */

const COMMAND_MS = 180_000;
const THOUGHT_MS = 180_000;
const SEARCH_MS = 120_000;
const QUICK_MS = 60_000;
const OTHER_TOOL_MS = 90_000;

const TOOL_WINDOW_MS: Record<string, number> = {
  shell_command: COMMAND_MS,
  exec: COMMAND_MS,
  exec_command: COMMAND_MS,
  // For a command that goes on in the background.
  wait: COMMAND_MS,
  web_search: SEARCH_MS,
  update_plan: QUICK_MS,
  read_file: QUICK_MS,
};

export function stallWindowOf(turn: TurnProgress | null): number {
  if (turn === null) return QUICK_MS;
  if (turn.activeTool !== null) return TOOL_WINDOW_MS[turn.activeTool] ?? OTHER_TOOL_MS;
  return turn.reasoningTokens > 0 ? THOUGHT_MS : QUICK_MS;
}

/** The item in what Codex reports of one, if it's a pause that Codex takes. Nothing comes from it until it
 * goes on. */
function pauseIn(params: unknown): Record<string, unknown> | null {
  const item = isJsonObject(params) ? objectIn(params, "item") : null;
  return item?.type === "sleep" ? item : null;
}

export function isPause(params: unknown): boolean {
  return pauseIn(params) !== null;
}

/** How long Codex says that it pauses, or null when it doesn't. */
export function announcedPauseMs(params: unknown): number | null {
  const ms = numberIn(pauseIn(params), "durationMs");
  return ms !== null && ms > 0 ? ms : null;
}
