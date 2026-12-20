/**
 * The tokens-per-second reading both session-token services show:
 * cumulative token counts in, sampled at the session file's write
 * times, and a smoothed rate out that covers only the stretches in
 * which the file was being written.
 */

const TPS_MAX = 999;
const WINDOW_MS = 60_000;
const IDLE_GAP_MS = 10_000;
/** The window must span this much file time before a rate is given.
 * Constraint: a session's first pair of samples is a step, since the
 * cache-creation tokens land all at once. Two seconds lets that spike
 * pass, and a rate still shows within a few seconds of a turn. */
const MIN_WINDOW_AGE_MS = 2_000;
const MIN_TOKEN_DELTA = 5;

interface Sample {
  atMs: number;
  tokens: number;
}

export class TpsTracker {
  private prevSessionId: string | null = null;
  private lastValue: number | null = null;
  private samples: Sample[] = [];
  /** The last token count seen, kept through an idle clear. Constraint:
   * with the window just emptied, a repeat of the old count would
   * otherwise enter as a new baseline under an old timestamp, and the
   * next real sample would average against it and sag the rate. */
  private lastObservedTokens: number | null = null;
  /** True when the next sample only anchors the window and is not
   * measured: at the start, on a session change, and after an idle gap. */
  private awaitingBaseline = true;
  /** Wall-clock time of the last sample with a new count. Constraint:
   * the file stops being written when a turn ends or stalls in a tool,
   * so only the wall clock can tell that the rate has gone stale. */
  private lastSampleWallMs = 0;

  /** Takes a cumulative token count at a file write time and returns
   * the smoothed rate, or null before there is enough to compute one.
   * A pause or a thin window returns the rate already held. */
  add(sessionId: string, atMs: number, tokens: number): number | null {
    if (sessionId !== this.prevSessionId) {
      this.reset();
      this.prevSessionId = sessionId;
    }

    // Constraint: this wall-clock check runs before the unchanged-count
    // guard below, which would otherwise return the last rate on every
    // poll after a turn and pin a stale spike on the widget.
    const nowWall = Date.now();
    if (
      this.lastSampleWallMs > 0 &&
      nowWall - this.lastSampleWallMs > IDLE_GAP_MS
    ) {
      this.samples = [];
      this.lastValue = null;
      this.awaitingBaseline = true;
    }

    const last = this.samples[this.samples.length - 1];

    if (this.lastObservedTokens !== null && tokens < this.lastObservedTokens) {
      // The count fell, as a compaction makes it. The rate goes too,
      // so the widget shows no activity on a session that just shed
      // tokens. This count is the new anchor.
      this.samples = [];
      this.lastValue = null;
      this.lastObservedTokens = tokens;
    } else if (last !== undefined && atMs - last.atMs > IDLE_GAP_MS) {
      // A gap in file time, as a tool wait leaves. The rate is kept so
      // the reading does not blank, and the next sample re-anchors so
      // the tokens that piled up in the pause are not measured.
      this.samples = [];
      this.awaitingBaseline = true;
    }

    // Constraint: the file is also written with no new tokens (tool
    // results, sidecar entries), so only a count that grew is a sample.
    if (this.lastObservedTokens !== null && tokens === this.lastObservedTokens) {
      return this.lastValue;
    }

    this.lastSampleWallMs = nowWall;

    if (this.awaitingBaseline) {
      // The anchor is recorded and not measured, so the first window
      // covers only what arrived after the watch began.
      this.lastObservedTokens = tokens;
      this.awaitingBaseline = false;
      return this.lastValue;
    }

    this.samples.push({ atMs, tokens });
    this.lastObservedTokens = tokens;
    const cutoff = atMs - WINDOW_MS;
    while (this.samples.length > 1 && this.samples[0].atMs < cutoff) {
      this.samples.shift();
    }

    if (this.samples.length < 2) return this.lastValue;

    const oldest = this.samples[0];
    const newest = this.samples[this.samples.length - 1];
    const tokenDelta = newest.tokens - oldest.tokens;
    const timeDeltaMs = newest.atMs - oldest.atMs;

    if (timeDeltaMs < MIN_WINDOW_AGE_MS) return this.lastValue;
    if (tokenDelta < MIN_TOKEN_DELTA) return this.lastValue;

    this.lastValue = Math.min(TPS_MAX, (tokenDelta / timeDeltaMs) * 1000);
    return this.lastValue;
  }

  reset(): void {
    this.prevSessionId = null;
    this.lastValue = null;
    this.samples = [];
    this.lastObservedTokens = null;
    this.awaitingBaseline = true;
    this.lastSampleWallMs = 0;
  }
}
