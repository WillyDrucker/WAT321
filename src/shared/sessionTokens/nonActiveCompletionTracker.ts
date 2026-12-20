import type { NonActiveCompletion } from "../../engine/notifications/responseCompleteDetector";

/**
 * Watches the workspace's sessions other than the active one, so a
 * completion notification can fire for a session the widget does not
 * follow. `observe` takes every poll's full candidate list and queues a
 * completion for each completed turn of a non-active candidate it has
 * not seen before, and `drain` hands the queue over. Generic over the
 * candidate: the provider says how to key it and how to read it.
 */

interface NonActiveCompletionTrackerConfig<C> {
  /** A new completed turn counts only while the candidate's file time
   * is inside this window, so a session that was done before this
   * process started does not fire when first seen. It exceeds the
   * rescan cadence, so a session that finishes just after a rescan
   * still counts. */
  freshWindowMs: number;
  keyOf: (candidate: C) => string;
  /** When the candidate's newest turn completed, by the time on the
   * entry that completed it, or null when its file does not end on one. */
  completedTurnAtOf: (candidate: C) => number | null;
  mtimeOf: (candidate: C) => number;
  /** Builds the completion of a candidate at the moment its turn is
   * seen completed. The tracker adds the turn's own time. */
  buildCompletion: (candidate: C, now: number) => Omit<NonActiveCompletion, "completedTurnAt">;
}

export class NonActiveCompletionTracker<C> {
  /** The newest completed turn seen per candidate, reported or not. */
  private readonly lastTurnAt = new Map<string, number | null>();
  private pending: NonActiveCompletion[] = [];

  constructor(private readonly config: NonActiveCompletionTrackerConfig<C>) {}

  /** Folds in this poll's candidates, `activeKey` being the session the
   * widget follows, or null with none. A key the poll no longer holds
   * is dropped. */
  observe(candidates: readonly C[], activeKey: string | null, now: number): void {
    const seen = new Set<string>();
    for (const candidate of candidates) {
      const key = this.config.keyOf(candidate);
      seen.add(key);
      const turnAt = this.config.completedTurnAtOf(candidate);
      const known = this.lastTurnAt.has(key);
      const prevTurnAt = this.lastTurnAt.get(key) ?? null;
      // A tail read mid-write or after a new prompt names no completed
      // turn, and the last one seen stays, so it never fires twice.
      this.lastTurnAt.set(key, turnAt ?? prevTurnAt);

      // The active session is recorded and never queued, because its
      // own path reports it. A session seen for the first time is
      // recorded too. A write that completes no new turn fires nothing.
      if (key === activeKey || !known) continue;
      if (turnAt === null || turnAt === prevTurnAt) continue;
      if (now - this.config.mtimeOf(candidate) > this.config.freshWindowMs) continue;
      this.pending.push({ ...this.config.buildCompletion(candidate, now), completedTurnAt: turnAt });
    }
    for (const key of this.lastTurnAt.keys()) {
      if (!seen.has(key)) this.lastTurnAt.delete(key);
    }
  }

  /** True while a completion waits to be drained. */
  get hasPending(): boolean {
    return this.pending.length > 0;
  }

  /** The completions queued since the last call. */
  drain(): NonActiveCompletion[] {
    if (this.pending.length === 0) return [];
    const out = this.pending;
    this.pending = [];
    return out;
  }

  reset(): void {
    this.lastTurnAt.clear();
    this.pending = [];
  }
}
