import type { LastEntryKind } from "../turnState";

/**
 * How two sessions compare by what they are doing: by activity first,
 * then by file time. A Codex rollout has only this to go by, and a
 * Claude session is ranked by it when nothing better tells two apart.
 * Constraint: where the bridge writes a rollout on most prompts, file
 * time alone lets it outrank the session the user just typed into.
 */

/** Weight per tail classification. A turn in flight weighs most, a
 * pending prompt next, and a done, aborted, compacted, or unknown tail
 * is idle. */
const ACTIVITY_SCORE: Partial<Record<LastEntryKind, number>> = {
  "assistant-pending": 3,
  user: 2,
  "assistant-done": 1,
};

/** How recent a write must be for its activity to count, so an
 * orphaned mid-turn transcript from days ago cannot outrank a session
 * that is really active. Five minutes covers the longest turn expected.
 * A candidate outside it still competes on file time. */
const ACTIVITY_FRESHNESS_MS = 5 * 60_000;

/** A write this recent outranks every other signal: the user is here
 * now. Constraint: a turn that stays silent for longer (deep reasoning,
 * a slow tool) drops out of it while the user still waits. */
const HOT_RECENCY_MS = 60_000;

export interface ActivityRank {
  mtime: number;
  activity: number;
  isHot: boolean;
}

/** Scores one candidate from its tail classification and file time. */
export function rankActivity(
  turnState: LastEntryKind,
  mtime: number,
  now: number
): ActivityRank {
  const fresh = now - mtime <= ACTIVITY_FRESHNESS_MS;
  return {
    mtime,
    activity: fresh ? (ACTIVITY_SCORE[turnState] ?? 0) : 0,
    isHot: now - mtime <= HOT_RECENCY_MS,
  };
}

/** Positive when `a` outranks `b`, negative when `b` outranks `a`,
 * zero on a full tie: hot recency first, then activity, then mtime. */
export function compareActivity(a: ActivityRank, b: ActivityRank): number {
  if (a.isHot !== b.isHot) return a.isHot ? 1 : -1;
  if (a.activity !== b.activity) return a.activity - b.activity;
  return a.mtime - b.mtime;
}
