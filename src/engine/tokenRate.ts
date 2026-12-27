/**
 * Tokens per second out of a token count that grows. It covers only the stretches in which tokens came, so
 * a pause doesn't drag the rate down, and a turn that ended doesn't leave its last rate standing.
 */

const MOST = 999;
const WINDOW_MS = 60_000;
const PAUSE_MS = 10_000;
/** The first two counts of a session are one big step, since its cache arrives at once. Over two seconds
 * that evens out. */
const SHORTEST_SPAN_MS = 2_000;
const FEWEST_TOKENS = 5;

export class TokenRate {
  private session: string | null = null;
  private rate: number | null = null;
  private counts: { at: number; tokens: number }[] = [];
  /** The last count, also after a pause. Seen again it brings no new tokens. */
  private lastTokens: number | null = null;
  /** The next count is only where measuring starts: at first, and after a pause. What piled up until then
   * came at no rate anybody saw. */
  private startsAnew = true;
  private lastNewAt = 0;

  /** Takes the count as it stood at a time, such as the one of a file's last write. Null until there's
   * enough to go by. */
  add(session: string, at: number, tokens: number): number | null {
    if (session !== this.session) this.reset(session);
    const now = Date.now();
    // By the clock on the wall. A turn that ended writes nothing more, so only that can tell.
    if (this.lastNewAt > 0 && now - this.lastNewAt > PAUSE_MS) this.startOver(null);

    const last = this.counts.at(-1);
    if (this.lastTokens !== null && tokens < this.lastTokens) {
      // The session was compacted. This count is where measuring starts.
      this.counts = [];
      this.rate = null;
      this.lastTokens = tokens;
    } else if (last !== undefined && at - last.at > PAUSE_MS) {
      this.startOver(this.rate);
    }
    if (tokens === this.lastTokens) return this.rate;
    this.lastNewAt = now;
    this.lastTokens = tokens;
    if (this.startsAnew) {
      this.startsAnew = false;
      return this.rate;
    }
    this.counts.push({ at, tokens });
    while (this.counts.length > 1 && this.counts[0].at < at - WINDOW_MS) this.counts.shift();
    const span = at - this.counts[0].at;
    const gained = tokens - this.counts[0].tokens;
    if (span >= SHORTEST_SPAN_MS && gained >= FEWEST_TOKENS) this.rate = Math.min(MOST, (gained / span) * 1000);
    return this.rate;
  }

  reset(session: string | null = null): void {
    this.session = session;
    this.lastTokens = null;
    this.lastNewAt = 0;
    this.startOver(null);
  }

  private startOver(rate: number | null): void {
    this.counts = [];
    this.rate = rate;
    this.startsAnew = true;
  }
}
