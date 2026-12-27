import type { FinishedTurn } from "../../engine/notifications/responseCompleteDetector";

/** How to read a provider's candidates. */
interface CandidateReader<C> {
  /** A turn that ended longer ago is no news. It has to outlast the time between two looks. */
  newsMs: number;
  sessionIdOf(candidate: C): string;
  /** The time on the line that ended the newest turn, or null while one runs. */
  completedTurnAtOf(candidate: C): number | null;
  describe(candidate: C): Omit<FinishedTurn, "sessionId" | "completedTurnAt">;
}

/** Finds the turns that end in the project's other sessions, so a toast can name one the widget doesn't
 * follow. */
export class OtherSessionTurns<C> {
  /** The newest finished turn of each session, 0 for none. */
  private readonly newestTurnAt = new Map<string, number>();
  private found: FinishedTurn[] = [];

  constructor(private readonly reader: CandidateReader<C>) {}

  /** Of the followed session it only takes note, since the widget's own reading finds its turns. The same
   * goes for one that's seen for the first time. */
  observe(candidates: readonly C[], followedId: string | null, now: number): void {
    const gone = new Set(this.newestTurnAt.keys());
    for (const candidate of candidates) {
      const sessionId = this.reader.sessionIdOf(candidate);
      gone.delete(sessionId);
      const known = this.newestTurnAt.get(sessionId);
      const turnAt = this.reader.completedTurnAtOf(candidate) ?? 0;
      this.newestTurnAt.set(sessionId, Math.max(turnAt, known ?? 0));
      if (sessionId === followedId || known === undefined || turnAt <= known) continue;
      if (now - turnAt > this.reader.newsMs) continue;
      this.found.push({ ...this.reader.describe(candidate), sessionId, completedTurnAt: turnAt });
    }
    for (const sessionId of gone) this.newestTurnAt.delete(sessionId);
  }

  get hasNews(): boolean {
    return this.found.length > 0;
  }

  /** What was found since the last call. */
  take(): FinishedTurn[] {
    const found = this.found;
    this.found = [];
    return found;
  }

  reset(): void {
    this.newestTurnAt.clear();
    this.found = [];
  }
}
