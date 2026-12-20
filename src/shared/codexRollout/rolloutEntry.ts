import type { PlanState, PlanStep } from "./turnStageTypes";
import { BRIDGE_STAGE_ORDER, type BridgeStage } from "../../engine/bridgeTypes";

/**
 * The line-level pieces of Codex rollout parsing: the entry shape, the
 * forward-only stage step, plan arguments, and small text conversions.
 * All pure. Malformed JSON and missing fields come back as null, 0, or
 * "", so a parser never throws on a partial rollout.
 */

interface RolloutEntry {
  timestamp: string;
  type: string;
  payload?: Record<string, unknown>;
}

const ARGS_PREVIEW_LEN = 200;

export function splitLines(tail: string): string[] {
  return tail.split("\n");
}

export function* iterParsedEntries(
  lines: string[]
): Iterable<RolloutEntry> {
  for (const line of lines) {
    const entry = tryParseEntry(line);
    if (entry) yield entry;
  }
}

export function tryParseEntry(line: string): RolloutEntry | null {
  const trimmed = line.trim();
  if (!trimmed) return null;
  try {
    const parsed = JSON.parse(trimmed) as Record<string, unknown>;
    if (
      typeof parsed.timestamp !== "string" ||
      typeof parsed.type !== "string"
    ) {
      return null;
    }
    const payload =
      typeof parsed.payload === "object" && parsed.payload !== null
        ? (parsed.payload as Record<string, unknown>)
        : undefined;
    return { timestamp: parsed.timestamp, type: parsed.type, payload };
  } catch {
    return null;
  }
}

export function getPayloadType(entry: RolloutEntry): string | null {
  const t = entry.payload?.type;
  return typeof t === "string" ? t : null;
}

export function getPayloadField<T>(
  entry: RolloutEntry,
  field: string
): T | undefined {
  return entry.payload?.[field] as T | undefined;
}

/** The later of two stages. A stage never moves back, so a late
 * `function_call` after `task_complete` changes nothing. */
export function advanceStage(
  current: BridgeStage,
  candidate: BridgeStage
): BridgeStage {
  const currentIdx = BRIDGE_STAGE_ORDER.indexOf(current);
  const candidateIdx = BRIDGE_STAGE_ORDER.indexOf(candidate);
  return candidateIdx > currentIdx ? candidate : current;
}

/** The plan in the `arguments` of an `update_plan` call, which Codex
 * writes as a JSON string. An object is accepted too. Null on any
 * failure, so the caller keeps the plan it already has. */
export function parsePlanArguments(argsRaw: unknown): PlanState | null {
  let parsed: unknown = argsRaw;
  if (typeof argsRaw === "string") {
    if (argsRaw.length === 0) return null;
    try {
      parsed = JSON.parse(argsRaw);
    } catch {
      return null;
    }
  }
  // The decoded value can be anything JSON holds, `null` included, and
  // so can each row.
  if (typeof parsed !== "object" || parsed === null) return null;
  const planArray = (parsed as { plan?: unknown }).plan;
  if (!Array.isArray(planArray)) return null;
  const steps: PlanStep[] = [];
  for (const row of planArray as unknown[]) {
    if (typeof row !== "object" || row === null) continue;
    const { step, status } = row as { step?: unknown; status?: unknown };
    if (
      status !== "pending" &&
      status !== "in_progress" &&
      status !== "completed"
    ) {
      continue;
    }
    steps.push({ step: typeof step === "string" ? step : "", status });
  }
  if (steps.length === 0) return null;
  const currentIndex = steps.findIndex((s) => s.status === "in_progress");
  return { steps, currentIndex, totalSteps: steps.length };
}

export function parseIsoMs(iso: string): number | null {
  const t = new Date(iso).getTime();
  return Number.isFinite(t) ? t : null;
}

/** The start of a call's `arguments` for display, whether Codex wrote
 * a JSON string or an object. "" for a shape that will not serialize. */
export function argumentsPreview(args: unknown): string {
  if (typeof args === "string") return args.slice(0, ARGS_PREVIEW_LEN);
  if (args === null || args === undefined) return "";
  try {
    return JSON.stringify(args).slice(0, ARGS_PREVIEW_LEN);
  } catch {
    return "";
  }
}
