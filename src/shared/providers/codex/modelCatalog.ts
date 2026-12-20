/**
 * The models the dispatching Codex app-server reports for itself
 * through `model/list`, held in memory. Constraint: every codex binary
 * on the machine overwrites `~/.codex/models_cache.json` with its own
 * list, so that file can describe a binary the bridge never runs. The
 * catalog is empty until an app-server answers, callers fail open while
 * it is, and once filled it alone is the authority.
 */

/** A model OpenAI is retiring and the one Codex recommends in its
 * place. `retirementAtMs` is null when a source names a successor with
 * no date. */
export interface CodexModelUpgrade {
  model: string;
  retirementAtMs: number | null;
}

/** A speed tier a model offers beyond standard, such as Fast. `id` is
 * what `turn/start` takes as `serviceTier`, `name` what the user sees. */
export interface CodexServiceTier {
  id: string;
  name: string;
  description: string;
}

/** What the model and effort pickers draw from, in a shape either
 * source can fill. Constraint: `model/list` carries no context window,
 * so the compact limits are read from the cache file elsewhere. */
export interface CodexModelInfo {
  slug: string;
  displayName: string;
  description: string;
  defaultEffort: string | null;
  supportedEfforts: { effort: string; description: string }[];
  upgrade: CodexModelUpgrade | null;
  /** Empty when the model offers only standard speed, or when the
   * source that described it predates tiers. */
  serviceTiers: CodexServiceTier[];
}

/** A catalog row, with the two facts only `model/list` carries:
 * `hidden`, and `isDefault`, which the cache file can only guess at
 * through its priority order. */
export interface CodexCatalogEntry extends CodexModelInfo {
  hidden: boolean;
  isDefault: boolean;
}

let catalog: readonly CodexCatalogEntry[] | null = null;
let fetchedAtMs = 0;
/** The client asked last. Only its answer is taken, so a late answer
 * from a retired client or an earlier probe never replaces a newer one. */
let claimant: object | null = null;
/** The client whose answer the catalog holds, null for a saved copy. */
let answeredBy: object | null = null;

/** Marks `source` as the client asked last. From here on only its
 * answer fills the catalog, until another client is asked or the
 * catalog is cleared. */
export function claimCodexCatalog(source: object): void {
  claimant = source;
}

/** Replaces the catalog with an answer and returns true, or returns
 * false for a client that is no longer the one asked last. A saved
 * copy passes no `source`. Constraint: an empty answer is stored as no
 * catalog, since an app-server that lists nothing has failed and would
 * reject every slug. `fetchedAt` 0 is an unknown age: ask again. */
export function setCodexCatalog(
  next: readonly CodexCatalogEntry[],
  fetchedAt: number = Date.now(),
  source: object | null = null
): boolean {
  if (source !== null && source !== claimant) return false;
  catalog = next.length > 0 ? next : null;
  fetchedAtMs = catalog === null ? 0 : fetchedAt;
  answeredBy = catalog === null ? null : source;
  return true;
}

/** True when the catalog holds this client's own answer. */
export function codexCatalogAnsweredBy(source: object): boolean {
  return catalog !== null && answeredBy === source;
}

/** The live catalog, or null before any app-server answered. Never an
 * empty list. */
export function getCodexCatalog(): readonly CodexCatalogEntry[] | null {
  return catalog;
}

/** How old the answer is in ms. Infinity with no catalog or an unknown
 * age, so any age test says ask again. */
export function codexCatalogAgeMs(now: number = Date.now()): number {
  if (catalog === null || fetchedAtMs <= 0) return Number.POSITIVE_INFINITY;
  return Math.max(0, now - fetchedAtMs);
}

/** Drops the catalog and forgets who was asked, so an answer cannot
 * outlive the app-server that gave it, even one still on its way. */
export function clearCodexCatalog(): void {
  catalog = null;
  fetchedAtMs = 0;
  claimant = null;
  answeredBy = null;
}

/** The slug the app-server flags `isDefault`, which follows the binary.
 * Null with no catalog or no flagged entry. */
export function catalogDefaultSlug(): string | null {
  const entries = getCodexCatalog();
  if (entries === null) return null;
  return entries.find((e) => e.isDefault)?.slug ?? null;
}

/** The default effort of the model flagged `isDefault`. With
 * `catalogDefaultSlug` it is what Codex recommends for a new session,
 * read live so a change at OpenAI needs no change here. Null when
 * Codex did not say, and callers send that null and do not guess. */
export function catalogDefaultEffort(): string | null {
  const entries = getCodexCatalog();
  if (entries === null) return null;
  return entries.find((e) => e.isDefault)?.defaultEffort ?? null;
}
