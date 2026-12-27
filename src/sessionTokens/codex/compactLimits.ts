import { cacheFileContextWindow } from "../../shared/providers/codex/modelsCacheFile";

/** Where a Codex session is full, and where it compacts before that. Both hang on the model, and Codex only
 * writes the models' sizes in its cache file. */

/** What Codex counts as taken from the start, for its instructions and tools. It leaves this out on both
 * sides of its own percentage. */
export const CODEX_BASELINE_TOKENS = 12_000;

/** The part of the whole window that can be used, in percent, unless the file says otherwise. */
const USABLE_PCT = 95;
/** Where it compacts, in percent of the whole window. The user can lower it in `config.toml`, which nobody
 * reads here. */
const COMPACT_PCT = 90;
/** The usable window of the models with 272K, for a file that names none. */
const DEFAULT_USABLE_WINDOW = 258_400;

/** `usableWindow` is what the session's file says, for a model that the cache file doesn't have. */
export function compactLimits(usableWindow: number | null, model: string): { ceiling: number; autoCompactAt: number } {
  const known = cacheFileContextWindow(model);
  if (known === null) {
    const ceiling = Math.max(1, usableWindow ?? DEFAULT_USABLE_WINDOW);
    return { ceiling, autoCompactAt: Math.floor((ceiling * COMPACT_PCT) / USABLE_PCT) };
  }
  const { contextWindow, effectivePct } = known;
  return {
    ceiling: Math.floor((contextWindow * (effectivePct ?? USABLE_PCT)) / 100),
    autoCompactAt: Math.floor((contextWindow * COMPACT_PCT) / 100),
  };
}
