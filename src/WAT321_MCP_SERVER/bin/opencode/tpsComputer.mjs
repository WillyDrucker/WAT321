/**
 * Smoothed tokens-per-second for an inline opencode or local dispatch.
 * Mirrors the windowed math of `src/shared/sessionTokens/tpsTracker.ts`,
 * so these dispatches read in the same magnitude as Claude and Codex.
 * A rate comes from the oldest and newest sample in the window. An idle
 * gap empties the window, since a pause would otherwise smear the rate.
 */

const TPS_MAX = 999;
const TPS_WINDOW_MS = 60_000;
const TPS_IDLE_GAP_MS = 10_000;
const TPS_MIN_WINDOW_AGE_MS = 2_000;
const TPS_MIN_TOKEN_DELTA = 2;

export function makeTpsComputer() {
  const samples = [];
  let lastValue = 0;
  // Outlives a cleared window, so a repeat of the same count after a
  // clear is not taken for new tokens.
  let lastObservedTokens = null;
  // The first sample after a start or a clear only anchors the window.
  // Counted as a sample it would measure from tokens that accumulated
  // before watching began, and the first rate would peg at the cap.
  let awaitingBaseline = true;
  // When the count last changed. Progress stops arriving when a turn
  // ends, so without it the last in-flight rate would stand forever.
  let lastSampleWallMs = 0;

  return (atMs, totalTokens) => {
    const nowWall = Date.now();
    if (lastSampleWallMs > 0 && nowWall - lastSampleWallMs > TPS_IDLE_GAP_MS) {
      samples.length = 0;
      lastValue = 0;
      awaitingBaseline = true;
    }
    const last = samples[samples.length - 1];
    if (lastObservedTokens !== null && totalTokens < lastObservedTokens) {
      // The count fell. It is the new anchor itself, so the next
      // sample with more tokens enters the window directly.
      samples.length = 0;
      lastValue = 0;
      lastObservedTokens = totalTokens;
    } else if (last !== undefined && atMs - last.atMs > TPS_IDLE_GAP_MS) {
      samples.length = 0;
      awaitingBaseline = true;
    }
    if (lastObservedTokens !== null && totalTokens === lastObservedTokens) {
      return lastValue;
    }
    lastSampleWallMs = nowWall;
    if (awaitingBaseline) {
      lastObservedTokens = totalTokens;
      awaitingBaseline = false;
      return lastValue;
    }
    samples.push({ atMs, tokens: totalTokens });
    lastObservedTokens = totalTokens;
    const cutoff = atMs - TPS_WINDOW_MS;
    while (samples.length > 1 && samples[0].atMs < cutoff) {
      samples.shift();
    }
    if (samples.length < 2) return lastValue;
    const oldest = samples[0];
    const newest = samples[samples.length - 1];
    const tokenDelta = newest.tokens - oldest.tokens;
    const timeDeltaMs = newest.atMs - oldest.atMs;
    if (timeDeltaMs < TPS_MIN_WINDOW_AGE_MS) return lastValue;
    if (tokenDelta < TPS_MIN_TOKEN_DELTA) return lastValue;
    lastValue = Math.min(TPS_MAX, (tokenDelta / timeDeltaMs) * 1000);
    return lastValue;
  };
}
