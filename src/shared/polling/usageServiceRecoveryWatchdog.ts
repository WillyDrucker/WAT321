import { RECOVERY_CEILING_MS, RECOVERY_TICK_MS } from "./pollingTimings";
import type { TransitionStatus } from "../../engine/usageTransitionLog";
import type {
  TransitionLogger,
  TransitionSnapshot,
} from "./usageServiceTransitionLogger";

/**
 * The recovery watchdog of a usage service. On every tick it measures
 * the gap since the last real HTTPS attempt, and past
 * `RECOVERY_CEILING_MS` it forces a fetch that skips cache adoption.
 * Three states are left alone: `ok` has nothing to recover,
 * `not-connected` belongs to the discovery poller, and `no-auth` is
 * rechecked by every poll anyway.
 */

export interface RecoveryWatchdogDeps {
  getCurrentStatus(): TransitionStatus;
  /** When a request last went out. Cache adoption never moves it. */
  getLastFetchAttemptMs(): number;
  isDisposed(): boolean;
  isInFlight(): boolean;
  /** A refresh that skips cache adoption. */
  forceRefresh(): void;
  buildSnapshot(): TransitionSnapshot;
  transitionLogger: TransitionLogger;
}

export interface RecoveryWatchdog {
  dispose(): void;
}

export function startRecoveryWatchdog(
  deps: RecoveryWatchdogDeps
): RecoveryWatchdog {
  const tick = (): void => {
    if (deps.isDisposed()) return;
    if (deps.isInFlight()) return;
    const status = deps.getCurrentStatus();
    if (status === "ok") return;
    if (status === "not-connected") return;
    if (status === "no-auth") return;
    const sinceLastFetch = Date.now() - deps.getLastFetchAttemptMs();
    if (sinceLastFetch < RECOVERY_CEILING_MS) return;
    deps.transitionLogger.recordHeartbeat({
      status,
      reason: "recovery-ceiling-hit",
      snapshot: deps.buildSnapshot(),
    });
    deps.forceRefresh();
  };
  const timer = setInterval(tick, RECOVERY_TICK_MS);
  return {
    dispose: (): void => {
      clearInterval(timer);
    },
  };
}
