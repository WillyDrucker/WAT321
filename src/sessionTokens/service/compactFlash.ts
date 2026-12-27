/** Shows for a moment that a compaction is done. Claude and Codex only write one down when it's over, so
 * there's nothing to show while it runs. */
export class CompactFlash {
  private sessionId: string | null = null;
  private newestAt = 0;
  private until = 0;

  /** Until when it shows, or null. What happened before the session was followed is no news. */
  next(sessionId: string, compactedAt: number | null, showForMs: number): number | null {
    const now = Date.now();
    const isNewSession = sessionId !== this.sessionId;
    if (isNewSession) this.reset();
    this.sessionId = sessionId;
    if (compactedAt !== null && compactedAt > this.newestAt) {
      this.newestAt = compactedAt;
      if (!isNewSession) this.until = now + showForMs;
    }
    return now < this.until ? this.until : null;
  }

  reset(): void {
    this.sessionId = null;
    this.newestAt = 0;
    this.until = 0;
  }
}
