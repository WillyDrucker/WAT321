const REFRESH_MS = 1_000;

/** Lets the speed on an item change once a second. It moves with every write to a file, and would flicker. */
export class TpsThrottle {
  private shown: number | null = null;
  private changedAt = 0;
  private isBehind = false;

  /** What to show now. Goes in on every frame. */
  next(tokensPerSecond: number | null): number | null {
    const now = Date.now();
    this.isBehind = tokensPerSecond !== this.shown && now - this.changedAt < REFRESH_MS;
    if (!this.isBehind && tokensPerSecond !== this.shown) {
      this.shown = tokensPerSecond;
      this.changedAt = now;
    }
    return this.shown;
  }

  /** True while a newer speed waits for its second. */
  get isWaiting(): boolean {
    return this.isBehind;
  }

  /** For another session, whose first speed shows at once. */
  reset(): void {
    this.shown = null;
    this.changedAt = 0;
    this.isBehind = false;
  }
}
