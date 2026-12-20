/**
 * The compact-completion flash both providers share. Claude and Codex
 * write their compact marker only when the operation ends, so there is
 * no progress to show: a newly seen boundary arms a brief flash, and
 * anything else is idle. A provider's parser hands in a
 * `CompactObservation`. The machine dedupes by timestamp, holds the
 * flash back when a session is first attached, and returns to idle once
 * it expires.
 */

/** The estimate the health command shows with no recorded durations,
 * which is always the case for Codex. */
const DEFAULT_DURATION_MS = 120_000;

/** Cells in the flash bar, the width of the usage widgets' compact bar.
 * A flash fills all of them. */
const COMPACT_BAR_CELL_COUNT = 5;

/** What a provider's parser read from a transcript or rollout tail. */
interface CompactObservation {
  /** The newest compact boundary in the tail, in ms, or null. */
  newestBoundaryAt: number | null;
  /** How long a new boundary flashes. Claude holds a manual compact
   * longer than an automatic one. Codex's marker names no trigger. */
  flashDurationMs: number;
  /** Recent compact durations, for the health command. Codex records
   * none. */
  recentDurationsMs: readonly number[];
}

export interface CompactFlashSnapshot {
  state: "idle" | "flashing-completion";
  /** The mean of the recent durations, or the default. Shown by the
   * health command only. */
  estimatedDurationMs: number;
  /** 100 during a flash, 0 when idle. */
  percent: number;
  /** Filled cells in the bar: all of them during a flash, none idle. */
  barsFilled: number;
  /** When the flash expires, null outside one. The widget checks it on
   * every animation frame, so the flash ends the moment it passes. */
  flashUntil: number | null;
}

export class CompactFlashMachine {
  private lastBoundaryAt: number | null = null;
  private lastSeenSessionId: string | null = null;
  private recentDurationsMs: number[] = [];
  private flashUntil: number | null = null;

  /** Folds in an observation and returns the snapshot. The same
   * observation twice changes nothing, so a compact flashes once. */
  sync(args: {
    sessionId: string;
    observation: CompactObservation;
    now: number;
  }): CompactFlashSnapshot {
    const { sessionId, observation, now } = args;
    this.recentDurationsMs = [...observation.recentDurationsMs];

    // A session seen for the first time: its newest boundary is taken
    // as already seen, so a compact that happened earlier does not
    // flash now.
    if (sessionId !== this.lastSeenSessionId) {
      this.flashUntil = null;
      this.lastSeenSessionId = sessionId;
      this.lastBoundaryAt = observation.newestBoundaryAt;
      return this.buildSnapshot(now);
    }

    if (
      observation.newestBoundaryAt !== null &&
      (this.lastBoundaryAt === null ||
        observation.newestBoundaryAt > this.lastBoundaryAt)
    ) {
      this.lastBoundaryAt = observation.newestBoundaryAt;
      this.flashUntil = now + observation.flashDurationMs;
    }

    return this.buildSnapshot(now);
  }

  reset(): void {
    this.lastBoundaryAt = null;
    this.lastSeenSessionId = null;
    this.recentDurationsMs = [];
    this.flashUntil = null;
  }

  getDiagnostics(): {
    state: "idle" | "flashing-completion";
    estimatedDurationMs: number;
    recentDurationsMs: readonly number[];
  } {
    const flashActive = this.flashUntil !== null && Date.now() < this.flashUntil;
    return {
      state: flashActive ? "flashing-completion" : "idle",
      estimatedDurationMs: this.estimateDuration(),
      recentDurationsMs: [...this.recentDurationsMs],
    };
  }

  private estimateDuration(): number {
    if (this.recentDurationsMs.length === 0) return DEFAULT_DURATION_MS;
    const sum = this.recentDurationsMs.reduce((a, b) => a + b, 0);
    return Math.round(sum / this.recentDurationsMs.length);
  }

  private buildSnapshot(now: number): CompactFlashSnapshot {
    if (this.flashUntil !== null && now < this.flashUntil) {
      return {
        state: "flashing-completion",
        estimatedDurationMs: this.estimateDuration(),
        percent: 100,
        barsFilled: COMPACT_BAR_CELL_COUNT,
        flashUntil: this.flashUntil,
      };
    }
    this.flashUntil = null;
    return {
      state: "idle",
      estimatedDurationMs: this.estimateDuration(),
      percent: 0,
      barsFilled: 0,
      flashUntil: null,
    };
  }
}
