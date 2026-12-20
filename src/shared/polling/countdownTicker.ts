/**
 * A 60-second ticker both usage services run during a rate-limit park,
 * so the tooltip's reconnect countdown keeps moving between polls. It
 * stops itself once the service leaves the park.
 */

const DEFAULT_TICK_MS = 60_000;

export class CountdownTicker {
  private timer: ReturnType<typeof setInterval> | null = null;

  constructor(
    private readonly onTick: () => void,
    private readonly isRateLimited: () => boolean,
    private readonly tickMs: number = DEFAULT_TICK_MS
  ) {}

  start(): void {
    this.stop();
    this.timer = setInterval(() => {
      if (this.isRateLimited()) {
        this.onTick();
      } else {
        this.stop();
      }
    }, this.tickMs);
  }

  stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }
}
