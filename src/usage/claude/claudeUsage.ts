import { isJsonObject, numberIn, objectIn, objectsIn, textIn, type JsonObject } from "../../engine/json";

/** A limit, and how much of it is used, in percent. */
export interface ClaudeLimit {
  utilization: number;
  /** Null until the first message, which starts the limit's time. */
  resets_at: string | null;
}

/** What's shown of Anthropic's answer. The names are Anthropic's own, since a window with another version of
 * WAT321 reads it too. */
export interface ClaudeUsage {
  five_hour: ClaudeLimit | null;
  seven_day: ClaudeLimit | null;
  /** Every limit of the account as Anthropic lists them, those for a single model too. */
  limits: JsonObject[];
}

/** Null for an answer nobody can use, such as one with a limit that can't be read. */
export function parseClaudeUsage(answer: unknown): ClaudeUsage | null {
  if (!isJsonObject(answer)) return null;
  const [five_hour, seven_day] = [answer.five_hour, answer.seven_day].map(parseLimit);
  if (five_hour === undefined || seven_day === undefined) return null;
  return { five_hour, seven_day, limits: objectsIn(answer, "limits") };
}

function parseLimit(value: unknown): ClaudeLimit | null | undefined {
  if (value === null || value === undefined) return null;
  if (!isJsonObject(value)) return undefined;
  const utilization = numberIn(value, "utilization");
  return utilization === null ? undefined : { utilization, resets_at: textIn(value, "resets_at") };
}

/** True when the account has no limit for a session: the answer has one for the week, and Anthropic lists
 * none for a session either. A listed limit's `is_active` only marks the tightest one. */
export function hasNoSessionLimit({ five_hour, seven_day, limits }: ClaudeUsage): boolean {
  return five_hour === null && seven_day !== null && !limits.some(({ group }) => group === "session");
}

export function hasNoWeeklyLimit({ five_hour, seven_day, limits }: ClaudeUsage): boolean {
  return seven_day === null && five_hour !== null && !limits.some(({ group }) => group === "weekly");
}

/** The weekly limits that hold for a single model. */
export function modelLimits({ limits }: ClaudeUsage): { model: string; limit: ClaudeLimit }[] {
  return limits.flatMap((entry) => {
    const model = textIn(objectIn(objectIn(entry, "scope"), "model"), "display_name");
    const utilization = numberIn(entry, "percent");
    if (entry.group !== "weekly" || model === null || utilization === null) return [];
    return [{ model, limit: { utilization, resets_at: textIn(entry, "resets_at") } }];
  });
}
