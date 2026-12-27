import { isCacheRebuild, REBUILD_MIN_TOKENS } from "../cacheRebuild";
import type { FollowedSession } from "../sessionTokenState";

const FLASH_MS = 2_000;
const FRAME_MS = 500;
/** FRICTION: both frames are emoji. Next to an icon or a letter they'd have another width, and the text would
 * jump with every blink. */
const COLOR = { LOAD: "🟡", MISS: "🔴" };
const DARK = "⚫";

/**
 * The words that flash when the prompt cache was filled anew: LOAD after a compaction, and MISS when nobody
 * asked for it. A session's first turn is neither. Codex doesn't tell of its cache, so it only has LOAD, for
 * the compaction itself.
 */
export class CacheBanner {
  private sessionId: string | null = null;
  /** The newest compaction seen. */
  private compactAt = 0;
  /** What the last answer that was judged was given, so it's judged once. Null before the first. FRICTION: its
   * output isn't in there, since it still grows while the answer is written. */
  private judged: string | null = null;
  private isLoadNext = false;
  private flash: { word: keyof typeof COLOR; startedAt: number } | null = null;

  observe({ sessionId, lastCompactAt, claudeTurn }: Pick<FollowedSession, "sessionId" | "lastCompactAt" | "claudeTurn">): void {
    const compactAt = lastCompactAt ?? 0;
    if (sessionId !== this.sessionId) {
      this.sessionId = sessionId;
      // One from before is no news.
      this.compactAt = compactAt;
      this.judged = null;
      this.isLoadNext = false;
      this.flash = null;
    }
    const isCompacted = compactAt > this.compactAt;
    if (isCompacted) {
      this.compactAt = compactAt;
      this.isLoadNext = true;
    }
    if (claudeTurn === undefined) {
      if (isCompacted) this.start("LOAD");
      return;
    }

    const { usage } = claudeTurn;
    if (usage === null || usage.input + usage.cacheCreation + usage.cacheRead === 0) return;
    const given = `${usage.input} ${usage.cacheCreation} ${usage.cacheRead}`;
    if (given === this.judged) return;
    const isFirst = this.judged === null;
    this.judged = given;
    if (isFirst && !this.isLoadNext) return;
    // What's left after a compaction is still read from the cache, so only the size counts.
    if (this.isLoadNext && usage.cacheCreation >= REBUILD_MIN_TOKENS) this.start("LOAD");
    else if (!this.isLoadNext && isCacheRebuild(usage)) this.start("MISS");
  }

  /** The banner of this moment, or null. */
  textAt(now: number): string | null {
    if (this.flash === null) return null;
    const { word, startedAt } = this.flash;
    const elapsed = now - startedAt;
    if (elapsed >= FLASH_MS) return null;
    const dot = Math.floor(elapsed / FRAME_MS) % 2 === 0 ? COLOR[word] : DARK;
    return `${dot}${word}${dot}`;
  }

  private start(word: keyof typeof COLOR): void {
    this.flash = { word, startedAt: Date.now() };
    this.isLoadNext = false;
  }
}
