/**
 * The mail icon for a late reply. It blinks when one comes in and a few more times, each after an answer
 * of Claude's, so it reminds without a nag. After a while it goes, and the reply waits in the menu.
 */

const PULSES = 3;
const PULSE_MS = 3_000;
const VISIBLE_MS = 5 * 60_000;

export class MailPulse {
  private arrivedAt: number | null = null;
  private pulses = 0;
  private pulsedAt = 0;

  /** The inbox is empty, so the next reply starts anew. */
  reset(): void {
    this.arrivedAt = null;
  }

  /** Several answers in a row make one pulse. */
  pulseAgain(now: number): void {
    if (this.arrivedAt === null || now - this.arrivedAt > VISIBLE_MS) return;
    if (this.pulses >= PULSES || now - this.pulsedAt < PULSE_MS) return;
    this.pulsedAt = now;
    this.pulses++;
  }

  /** The icon while mail waits, or null once it has shown for long enough. A newer reply starts it anew. */
  icon(now: number, newestAgeMs: number | null, isFirstHalf: boolean): string | null {
    const arrivedAt = now - (newestAgeMs ?? 0);
    if (this.arrivedAt === null || arrivedAt > this.arrivedAt) {
      this.arrivedAt = arrivedAt;
      this.pulsedAt = arrivedAt;
      this.pulses = 1;
    }
    if (now - this.arrivedAt > VISIBLE_MS) return null;
    return now - this.pulsedAt < PULSE_MS && isFirstHalf ? "$(mail-read)" : "$(mail)";
  }
}
