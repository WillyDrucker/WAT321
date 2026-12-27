import { existsSync } from "node:fs";
import { discoveryPauseMs, POLL_INTERVAL_MS } from "./pollingTimings";

type Timer = ReturnType<typeof setTimeout>;

/** All timers of a usage service in one place, so none is left when it stops. */
export class PollSchedule {
  private readonly timers = new Set<Timer>();
  private isDisposed = false;

  /** Waits for a CLI that isn't installed yet. */
  startDiscovery(homeDir: string, onFound: () => void): void {
    const startedAt = Date.now();
    const look = (): void => {
      if (existsSync(homeDir)) onFound();
      else this.after(discoveryPauseMs(Date.now() - startedAt), look);
    };
    this.after(discoveryPauseMs(0), look);
  }

  startPolling(firstAfterMs: number, onPoll: () => void, onMinute: () => void): void {
    this.after(firstAfterMs, () => {
      onPoll();
      this.every(POLL_INTERVAL_MS, onPoll);
    });
    this.every(60_000, onMinute);
  }

  after(ms: number, run: () => void): void {
    if (this.isDisposed) return;
    const timer: Timer = setTimeout(() => {
      this.timers.delete(timer);
      run();
    }, ms);
    this.timers.add(timer);
  }

  private every(ms: number, run: () => void): void {
    if (!this.isDisposed) this.timers.add(setInterval(run, ms));
  }

  stop(): void {
    for (const timer of this.timers) clearTimeout(timer);
    this.timers.clear();
  }

  dispose(): void {
    this.isDisposed = true;
    this.stop();
  }
}
