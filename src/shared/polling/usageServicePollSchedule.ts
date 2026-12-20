import { DiscoveryPoller } from "./discoveryPoller";
import { POLL_INTERVAL_MS } from "./pollingTimings";
import {
  startRecoveryWatchdog,
  type RecoveryWatchdog,
  type RecoveryWatchdogDeps,
} from "./usageServiceRecoveryWatchdog";

/**
 * Every timer a usage service owns: the discovery poller that waits
 * for the auth dir, the startup delay, the poll interval, one-shot
 * retries, and the recovery watchdog. `UsageServiceBase` decides what
 * a tick does and this class decides when ticks happen, so disposing
 * the service is one call that cannot leak a handle.
 */
export class UsagePollSchedule {
  private timer: ReturnType<typeof setInterval> | null = null;
  private pendingTimers = new Set<ReturnType<typeof setTimeout>>();
  private recoveryWatchdog: RecoveryWatchdog | null = null;
  private discoveryPoller: DiscoveryPoller | null = null;
  private pollIntervalMs = POLL_INTERVAL_MS;
  private disposed = false;

  constructor(private readonly tick: () => void) {}

  /** The cadence in force, which a rate-limit park stretches. */
  getPollIntervalMs(): number {
    return this.pollIntervalMs;
  }

  /** Waits for the auth dir to appear. `onFound` fires once. */
  startDiscovery(authDir: string, onFound: () => void): void {
    this.discoveryPoller?.dispose();
    this.discoveryPoller = new DiscoveryPoller(authDir, onFound);
    this.discoveryPoller.start();
  }

  /** First tick after `delayMs`, then one every `POLL_INTERVAL_MS`. The
   * watchdog restarts with it, so a service that began in discovery is
   * covered by the recovery ceiling too. */
  startPolling(delayMs: number, watchdog: RecoveryWatchdogDeps): void {
    this.discoveryPoller?.stop();
    this.schedule(() => {
      this.tick();
      this.setPollInterval(POLL_INTERVAL_MS);
    }, delayMs);
    this.recoveryWatchdog?.dispose();
    this.recoveryWatchdog = startRecoveryWatchdog(watchdog);
  }

  /** Replaces the poll cadence and restarts the interval on it. */
  setPollInterval(ms: number): void {
    this.stopPolling();
    this.timer = setInterval(this.tick, ms);
    this.pollIntervalMs = ms;
  }

  stopPolling(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  /** A one-shot callback, tracked so dispose can clear it. */
  schedule(fn: () => void, ms: number): void {
    if (this.disposed) return;
    const handle = setTimeout(() => {
      this.pendingTimers.delete(handle);
      if (this.disposed) return;
      fn();
    }, ms);
    this.pendingTimers.add(handle);
  }

  dispose(): void {
    this.disposed = true;
    this.stopPolling();
    this.recoveryWatchdog?.dispose();
    this.recoveryWatchdog = null;
    for (const handle of this.pendingTimers) clearTimeout(handle);
    this.pendingTimers.clear();
    this.discoveryPoller?.dispose();
    this.discoveryPoller = null;
  }
}
