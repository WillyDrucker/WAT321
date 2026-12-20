import {
  compareActivity,
  rankActivity,
  type ActivityRank,
} from "../shared/sessionTokens/activityRanking";
import { isTurnInFlight, type LastEntryKind } from "../shared/turnState";

/**
 * Picks the rollout to follow from the ones a scan found for a
 * workspace, and counts the workspace's open sessions from the same
 * list. The order is the shared activity-first one, so a native Codex
 * session the user is typing into wins over an idle bridge rollout
 * whose last write happens to be newer.
 */

/** A rollout written this recently counts as an open session. Rollouts
 * stay on disk after the CLI exits, so age is the only sign of "open". */
const INVENTORY_WINDOW_MS = 30 * 60_000;

/** One of the workspace's rollouts as a scan read it. */
export interface RolloutCandidate {
  path: string;
  mtime: number;
  turnState: LastEntryKind;
  /** The time on the entry that completed its newest turn, or null. */
  completedTurnAt: number | null;
  cwd: string;
}

export interface RolloutDiscoveryResult {
  /** The rollout to follow, or null when the workspace has none. */
  path: string | null;
  /** The workspace's open sessions. */
  total: number;
  /** How many of them have a turn in flight. */
  inProgress: number;
  /** Every rollout of the workspace the scan read. */
  candidates: RolloutCandidate[];
}

export function rankRollouts(
  candidates: RolloutCandidate[],
  now: number
): RolloutDiscoveryResult {
  let best: { path: string; rank: ActivityRank } | null = null;
  let total = 0;
  let inProgress = 0;
  for (const c of candidates) {
    if (now - c.mtime <= INVENTORY_WINDOW_MS) {
      total++;
      if (isTurnInFlight(c.turnState)) inProgress++;
    }
    const rank = rankActivity(c.turnState, c.mtime, now);
    if (best === null || compareActivity(rank, best.rank) > 0) {
      best = { path: c.path, rank };
    }
  }
  return { path: best?.path ?? null, total, inProgress, candidates };
}
