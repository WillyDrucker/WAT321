/**
 * Holds the tokens-per-second number a widget shows and lets it change
 * once a second. The raw reading moves with every transcript write, and
 * drawing each change makes the number flicker. Each widget owns one,
 * and resets it when the session changes so the new session's first
 * reading shows at once.
 */

const REFRESH_INTERVAL_MS = 1_000;

export class TpsThrottle {
  private lastUpdateMs = 0;
  private displayedTps: number | null | undefined = undefined;

  /** The value to show now. Pass the latest reading on every render.
   * It is taken once the interval has passed, and until then the value
   * already shown is returned. */
  next(currentTps: number | null | undefined): number | null | undefined {
    const now = Date.now();
    if (now - this.lastUpdateMs >= REFRESH_INTERVAL_MS) {
      this.displayedTps = currentTps;
      this.lastUpdateMs = now;
    }
    return this.displayedTps;
  }

  reset(): void {
    this.lastUpdateMs = 0;
    this.displayedTps = undefined;
  }
}
