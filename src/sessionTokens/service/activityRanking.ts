import type { LastEntryKind } from "./turnState";

/** Which of two sessions the user is with, by what they do and when they last wrote. FRICTION: the bridge
 * writes to its session with most prompts, so by time alone it wins over the one the user types in. */

const ACTIVITY: Partial<Record<LastEntryKind, number>> = { "assistant-pending": 3, user: 2, "assistant-done": 1 };

/** Longer than a turn is silent, or one that broke off days ago would count as running. */
const FRESH_MS = 5 * 60_000;
/** Somebody is there right now, which counts before all else. */
const HOT_MS = 60_000;

export interface ActivityRank {
  mtime: number;
  activity: number;
  isHot: boolean;
}

export function rankActivity(turnState: LastEntryKind, mtime: number, now: number): ActivityRank {
  const ageMs = now - mtime;
  return { mtime, activity: ageMs <= FRESH_MS ? (ACTIVITY[turnState] ?? 0) : 0, isHot: ageMs <= HOT_MS };
}

/** Positive when `a` comes first. */
export function compareActivity(a: ActivityRank, b: ActivityRank): number {
  return Number(a.isHot) - Number(b.isHot) || a.activity - b.activity || a.mtime - b.mtime;
}
