import { existsSync } from "node:fs";
import { compareActivity, rankActivity } from "../service/activityRanking";
import { LOOK_EVERY_MS, SEARCH_EVERY_MS } from "../service/lookTimings";
import { isTurnInFlight } from "../service/turnState";
import { readFollowedRollout, storeFollowedRollout } from "./followedRolloutStore";
import { type FoundRollout, RolloutSearch } from "./rolloutSearch";

/** Codex leaves a session's file where it is, so only its age says that somebody has it open. */
const OPEN_FOR_MS = 30 * 60_000;

/** Says which Codex session of the project the widget follows, and searches for others when it's time. */
export class RolloutPicker {
  /** The project's sessions that are open, as the last search counted them. */
  openSessions = { total: 0, inProgress: 0 };
  private readonly search: RolloutSearch;
  private followed: FoundRollout | null;
  private searchedAt = 0;
  private isSearchWanted = false;

  /** `onFound` gets all of the project's sessions after each search. */
  constructor(
    workspacePath: string,
    private readonly onFound: (rollouts: readonly FoundRollout[], followed: FoundRollout | null, now: number) => void
  ) {
    this.search = new RolloutSearch(workspacePath);
    const last = readFollowedRollout();
    this.followed = last === null ? null : this.search.read(last);
  }

  /** A file changed. FRICTION: it's one of any project on the PC, up to ten times a second in a busy turn. So
   * only a file that came or went is searched for at once, and one that was written at the next look. */
  noteChange(isRenamed: boolean): void {
    if (isRenamed) this.searchedAt = 0;
    else this.isSearchWanted = true;
  }

  /** Null when the project has no session. One whose file is gone was deleted. */
  pick(now: number): FoundRollout | null {
    const sinceSearch = now - this.searchedAt;
    const waitsFor = this.isSearchWanted ? LOOK_EVERY_MS : this.followed === null ? 0 : SEARCH_EVERY_MS;
    if (sinceSearch >= waitsFor) {
      const rollouts = this.search.find(this.followed?.path ?? null);
      this.openSessions = countOpen(rollouts, now);
      const best = mostActive(rollouts, now);
      this.follow(best);
      this.searchedAt = now;
      this.isSearchWanted = false;
      this.onFound(rollouts, best, now);
    }
    if (this.followed !== null && !existsSync(this.followed.path)) this.followed = null;
    return this.followed;
  }

  forget(): void {
    this.search.forget();
    this.searchedAt = 0;
    this.isSearchWanted = false;
    this.followed = null;
    storeFollowedRollout(null);
  }

  private follow(rollout: FoundRollout | null): void {
    if (rollout === null) return;
    if (rollout.path !== this.followed?.path) storeFollowedRollout(rollout.path);
    this.followed = rollout;
  }
}

/** A session the user types into comes before the bridge's, even when that one wrote last. */
function mostActive(rollouts: readonly FoundRollout[], now: number): FoundRollout | null {
  const ranked = rollouts.map((rollout) => ({ rollout, rank: rankActivity(rollout.turn.kind, rollout.mtime, now) }));
  return ranked.sort((a, b) => compareActivity(b.rank, a.rank)).at(0)?.rollout ?? null;
}

function countOpen(rollouts: readonly FoundRollout[], now: number): { total: number; inProgress: number } {
  const open = rollouts.filter(({ mtime }) => now - mtime <= OPEN_FOR_MS);
  return { total: open.length, inProgress: open.filter(({ turn }) => isTurnInFlight(turn.kind)).length };
}
