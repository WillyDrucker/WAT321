import type { TurnRollout } from "./turnRollout";

/**
 * Polls a turn's rollout for the reply when the RPC path did not
 * deliver it. Codex can take seconds to commit the final message after
 * an interrupt, so recovery watches for a window instead of looking
 * once.
 */

export interface RecoveryWindow {
  /** Total wall-clock budget before `onTimeout` fires. */
  deadlineMs: number;
  /** Cadence of the rollout read inside the window. */
  pollMs: number;
}

/** After a stall or hard-cap interrupt. Long enough for Codex to flush
 * a reply it was mid-stream on, short enough that a turn that is truly
 * stuck does not hold the status bar. */
export const INTERRUPT_RECOVERY_WINDOW: RecoveryWindow = {
  deadlineMs: 30_000,
  pollMs: 1_000,
};

/** After a `turn/completed` that carried no usable reply. The
 * notification has already arrived, so the rollout either holds the
 * reply now or never will. */
export const COMPLETED_TURN_RECOVERY_WINDOW: RecoveryWindow = {
  deadlineMs: 5_000,
  pollMs: 1_000,
};

/** The background watch after the first recovery gives up. The caller's
 * wait has already returned, so nothing is held up: a reply that lands
 * inside this window simply arrives in the inbox. */
export const LATE_DELIVERY_WINDOW: RecoveryWindow = {
  deadlineMs: 30 * 60_000,
  pollMs: 5_000,
};

interface RecoveryPollOptions {
  window: RecoveryWindow;
  rollout: TurnRollout;
  isSettled: () => boolean;
  onRecovered: (text: string) => void;
  onTimeout: () => void;
}

/** Poll the turn's rollout until it holds the reply, or the window's
 * deadline passes. */
export function pollRolloutForReply(opts: RecoveryPollOptions): void {
  const startedAt = Date.now();
  const { deadlineMs, pollMs } = opts.window;
  const tick = (): void => {
    if (opts.isSettled()) return;
    const recovered = opts.rollout.completedReply();
    if (recovered !== null) {
      opts.onRecovered(recovered);
      return;
    }
    if (Date.now() - startedAt >= deadlineMs) {
      opts.onTimeout();
      return;
    }
    setTimeout(tick, pollMs);
  };
  setTimeout(tick, pollMs);
}
