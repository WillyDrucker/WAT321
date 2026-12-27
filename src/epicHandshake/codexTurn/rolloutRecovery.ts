import type { TurnRollout } from "./turnRollout";

/**
 * Waits for a turn's answer in the session's file when Codex didn't hand it over. It can write the last
 * message seconds after it was stopped.
 */

export interface RecoveryWindow {
  deadlineMs: number;
  pollMs: number;
}

/** After a stop. Codex may be in the middle of its last sentence. */
export const INTERRUPT_RECOVERY_WINDOW: RecoveryWindow = {
  deadlineMs: 30_000,
  pollMs: 1_000,
};

/** After an end without an answer. It's there by now, or it never will be. */
export const COMPLETED_TURN_RECOVERY_WINDOW: RecoveryWindow = {
  deadlineMs: 5_000,
  pollMs: 1_000,
};

/** After both. Claude no longer waits, so an answer that comes now goes to the inbox. */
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
