import { isJsonObject, numberIn, objectIn, textIn, type JsonObject } from "../../engine/json";

/** A limit, and how much of it is used. */
export interface CodexLimit {
  used_percent: number;
  limit_window_seconds: number;
  /** In seconds, as all of OpenAI's times. */
  reset_at: number;
}

/** What's shown of OpenAI's answer. The names are OpenAI's own, since a window with another version of WAT321
 * reads it too. The answer also names the account and its owner, and that's left out. */
export interface CodexUsage {
  plan_type: string;
  rate_limit: { primary_window: CodexLimit | null; secondary_window: CodexLimit | null } | null;
  credits: { has_credits: boolean; unlimited: boolean; balance: string | null } | null;
}

/** Null for an answer nobody can use. A limit that can't be read counts as none, so it never shows as 0. */
export function parseCodexUsage(answer: unknown): CodexUsage | null {
  if (!isJsonObject(answer) || typeof answer.plan_type !== "string") return null;
  const limits = objectIn(answer, "rate_limit");
  if (limits === null && answer.rate_limit !== null) return null;
  const credits = objectIn(answer, "credits");
  return {
    plan_type: answer.plan_type,
    rate_limit: limits && {
      primary_window: parseLimit(objectIn(limits, "primary_window")),
      secondary_window: parseLimit(objectIn(limits, "secondary_window")),
    },
    credits: credits && {
      has_credits: credits.has_credits === true,
      unlimited: credits.unlimited === true,
      balance: textIn(credits, "balance"),
    },
  };
}

function parseLimit(limit: JsonObject | null): CodexLimit | null {
  const used_percent = numberIn(limit, "used_percent");
  const limit_window_seconds = numberIn(limit, "limit_window_seconds");
  const reset_at = numberIn(limit, "reset_at");
  if (used_percent === null || limit_window_seconds === null || reset_at === null) return null;
  return limit_window_seconds > 0 ? { used_percent, limit_window_seconds, reset_at } : null;
}
