import {
  KICKSTART_ACTIVITY_WINDOW_MS,
  KICKSTART_ESCALATION_MS,
} from "./pollingTimings";

/**
 * Decides when a rate-limited usage service may wake early because the
 * user is working again. Each failed kickstart round raises the minimum
 * park before the next, until the gate is in effect off and the backoff
 * timer drives retries. A good fetch or Reset WAT321 clears it.
 */

/** Quick retries a kickstart wake gets before the round counts as failed
 * and the escalation steps up. */
const POST_WAKE_STRIKES = 3;

export class KickstartGate {
  private consecutiveFailedKickstarts = 0;
  private postWakeStrikesRemaining = 0;
  private getActivityMs: (() => number | null) | null = null;

  /** The probe reports when the session-token service last saw its
   * transcript written. */
  setActivityProbe(probe: () => number | null): void {
    this.getActivityMs = probe;
  }

  /** Whether the service should wake from its park now. */
  shouldKickstart(now: number, rateLimitedAt: number): boolean {
    const step = Math.min(
      this.consecutiveFailedKickstarts,
      KICKSTART_ESCALATION_MS.length - 1
    );
    const minPark = KICKSTART_ESCALATION_MS[step];
    if (now - rateLimitedAt < minPark) return false;
    const activityMs = this.getActivityMs?.() ?? null;
    if (activityMs === null) return false;
    return now - activityMs <= KICKSTART_ACTIVITY_WINDOW_MS;
  }

  /** True with no recent session activity at `now`. A park that begins
   * idle is tagged cold-start, which renders as "Idle" and not as
   * "Paused". */
  isIdleAt(now: number): boolean {
    const activityMs = this.getActivityMs?.() ?? null;
    if (activityMs === null) return true;
    return now - activityMs > KICKSTART_ACTIVITY_WINDOW_MS;
  }

  /** A kickstart wake began: arm its quick retries. */
  onWake(): void {
    this.postWakeStrikesRemaining = POST_WAKE_STRIKES;
  }

  /** A 429 arrived after a wake. True means retry at the normal
   * cadence. False means the retries are spent, or none were armed, and
   * the service parks again. */
  consumeStrike(): boolean {
    if (this.postWakeStrikesRemaining <= 0) return false;
    this.postWakeStrikesRemaining--;
    if (this.postWakeStrikesRemaining > 0) return true;
    this.consecutiveFailedKickstarts = Math.min(
      this.consecutiveFailedKickstarts + 1,
      KICKSTART_ESCALATION_MS.length - 1
    );
    return false;
  }

  /** Clears the strikes and the escalation, on a good fetch or a
   * manual reset. */
  reset(): void {
    this.consecutiveFailedKickstarts = 0;
    this.postWakeStrikesRemaining = 0;
  }

  getDiagnostics(): { consecutiveFailedKickstarts: number; postWakeStrikesRemaining: number } {
    return {
      consecutiveFailedKickstarts: this.consecutiveFailedKickstarts,
      postWakeStrikesRemaining: this.postWakeStrikesRemaining,
    };
  }

  /** The probe's latest activity time, or null with no probe or no
   * session. */
  getCurrentActivityMs(): number | null {
    return this.getActivityMs?.() ?? null;
  }
}
