import { ACTIVE_WITHIN_MS, KICKSTART_AFTER_MS } from "./pollingTimings";

/** How often a service asks again right after it woke. */
const TRIES_AFTER_WAKE = 3;

/** Says when a rate limit may end early because the user is back at work. Each time that brings nothing, the
 * next one has to stand longer. */
export class KickstartGate {
  private failedRounds = 0;
  private triesLeft = 0;
  private lastActivity: () => number | null = () => null;

  /** `probe` says when the session was last written to. */
  setActivityProbe(probe: () => number | null): void {
    this.lastActivity = probe;
  }

  /** How long the session has been quiet, or null without one. */
  idleForMs(): number | null {
    const at = this.lastActivity();
    return at === null ? null : Math.max(0, Date.now() - at);
  }

  isIdle(): boolean {
    return (this.idleForMs() ?? Infinity) > ACTIVE_WITHIN_MS;
  }

  shouldWake(rateLimitedAt: number): boolean {
    return !this.isIdle() && Date.now() - rateLimitedAt >= KICKSTART_AFTER_MS[this.failedRounds];
  }

  onWake(): void {
    this.triesLeft = TRIES_AFTER_WAKE;
  }

  isWaking(): boolean {
    return this.triesLeft > 0;
  }

  /** A 429 came. True when the service just asks again, and false when it has to wait. */
  mayTryAgain(): boolean {
    if (this.triesLeft === 0) return false;
    if (--this.triesLeft > 0) return true;
    this.failedRounds = Math.min(this.failedRounds + 1, KICKSTART_AFTER_MS.length - 1);
    return false;
  }

  /** For an answer, and for Reset WAT321. */
  reset(): void {
    this.failedRounds = 0;
    this.triesLeft = 0;
  }

  getDiagnostics(): { consecutiveFailedKickstarts: number; postWakeStrikesRemaining: number } {
    return { consecutiveFailedKickstarts: this.failedRounds, postWakeStrikesRemaining: this.triesLeft };
  }
}
