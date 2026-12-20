import {
  catalogDefaultEffort,
  catalogDefaultSlug,
  getCodexCatalog,
  type CodexCatalogEntry,
  type CodexModelInfo,
  type CodexServiceTier,
} from "./modelCatalog";
import {
  cacheFileEffortLevels,
  cacheFileModelInfo,
  cacheFileSelectableModels,
} from "./modelsCacheFile";
import { hasUnlistedPin, listUnlistedPins } from "./unlistedModelPins";

/**
 * Model facts for Codex, answered in order of authority: the live
 * catalog the dispatching app-server lists, then the slugs the user
 * pinned, then `~/.codex/models_cache.json` for display only.
 * Constraint: only the catalog and the pins gate a session, and with
 * no catalog every gate fails open, because the file can describe
 * another codex binary. `~/.codex/config.toml` is read nowhere.
 */

/** Every slug the running Codex lists, hidden ones included. Catalog
 * only: an empty list means the app-server could not be asked, which
 * the repair picker reports as such. The file is no fallback here,
 * since it may list another binary's models. */
export function listKnownCodexSlugs(): string[] {
  const catalog = getCodexCatalog();
  return catalog === null ? [] : catalog.map((entry) => entry.slug);
}

/** Every reasoning level a known model advertises, with the first
 * description seen for it: from the catalog once it has answered, else
 * from the file. Reading them keeps a list OpenAI defines out of source. */
export function listCodexEffortLevelsAcrossModels(): {
  effort: string;
  description: string;
}[] {
  const catalog = getCodexCatalog();
  if (catalog === null) return cacheFileEffortLevels();
  const out: { effort: string; description: string }[] = [];
  const seen = new Set<string>();
  for (const entry of catalog) {
    for (const level of entry.supportedEfforts) {
      if (seen.has(level.effort)) continue;
      seen.add(level.effort);
      out.push(level);
    }
  }
  return out;
}

/** The level names alone, for validating a saved one. */
export function listKnownCodexEffortLevels(): ReadonlySet<string> {
  return new Set(listCodexEffortLevelsAcrossModels().map((l) => l.effort));
}

/** True when the running Codex lists this slug, or the user pinned it.
 * Constraint: no catalog means it cannot be checked, which must never
 * mean rejected. An old codex, an app-server that will not spawn, or a
 * window that has not asked yet would otherwise block every resume. */
export function isKnownCodexModel(slug: string | null): boolean {
  if (!slug) return true;
  const catalog = getCodexCatalog();
  if (catalog === null) return true;
  if (catalog.some((entry) => entry.slug === slug)) return true;
  return hasUnlistedPin(slug);
}

/** True for a model Codex keeps out of its own picker, a hidden
 * catalog entry, or one the user pinned by slug. */
export function isUnlistedCodexModel(slug: string): boolean {
  const catalog = getCodexCatalog();
  const entry = catalog?.find((e) => e.slug === slug);
  if (entry !== undefined) return entry.hidden;
  return hasUnlistedPin(slug);
}

/** The model Codex runs when none is named: the catalog entry flagged
 * `isDefault`, else the first selectable model of the file, which has
 * no such flag. Null when neither can answer. */
export function defaultCodexModelSlug(): string | null {
  const fromCatalog = catalogDefaultSlug();
  if (fromCatalog !== null) return fromCatalog;
  const selectable = listSelectableCodexModels();
  return selectable.length > 0 ? selectable[0].slug : null;
}

/** The effort Codex recommends for that model. Null when no source
 * knows it, and null is legal to send: `turn/start` reads it as
 * "inherit", which beats inventing a level. */
export function defaultCodexEffortLevel(): string | null {
  const fromCatalog = catalogDefaultEffort();
  if (fromCatalog !== null) return fromCatalog;
  const slug = defaultCodexModelSlug();
  if (slug === null) return null;
  return getCodexModelInfo(slug)?.defaultEffort ?? null;
}

/** A model's details, from the catalog first so a model the running
 * Codex supports shows its real name and efforts. Null when no source
 * knows the slug, and callers then show the slug alone. */
export function getCodexModelInfo(slug: string): CodexModelInfo | null {
  const catalog = getCodexCatalog();
  if (catalog !== null) {
    const hit = catalog.find((entry) => entry.slug === slug);
    if (hit) return toPlainInfo(hit);
  }
  return cacheFileModelInfo(slug);
}

/** The speed tiers a model offers beyond standard, in Codex's order.
 * Empty when it offers none or no source describes it. */
export function codexServiceTiers(slug: string | null): readonly CodexServiceTier[] {
  if (slug === null) return [];
  return getCodexModelInfo(slug)?.serviceTiers ?? [];
}

/** True when the model offers this tier. Constraint: false for a model
 * no source describes. Codex drops an unknown tier without an error,
 * so one that cannot be confirmed falls back to standard. */
export function codexModelOffersServiceTier(slug: string, tier: string): boolean {
  return getCodexModelInfo(slug)?.serviceTiers.some((t) => t.id === tier) ?? false;
}

/** The models the picker offers by default, the ones Codex itself
 * shows. The catalog's order is Codex's own, and the file's entries
 * are filtered and sorted. */
export function listSelectableCodexModels(): CodexModelInfo[] {
  const catalog = getCodexCatalog();
  if (catalog !== null) {
    return catalog.filter((entry) => !entry.hidden).map(toPlainInfo);
  }
  return cacheFileSelectableModels();
}

/** The models under the picker's Unlisted heading: hidden catalog
 * entries, then pinned slugs the catalog does not carry. A pin is a
 * slug alone until some source describes it. */
export function listUnlistedCodexModels(): CodexModelInfo[] {
  const catalog = getCodexCatalog();
  const hidden =
    catalog === null ? [] : catalog.filter((entry) => entry.hidden).map(toPlainInfo);
  const known = new Set(hidden.map((m) => m.slug));
  if (catalog !== null) for (const entry of catalog) known.add(entry.slug);
  const pinned = listUnlistedPins()
    .filter((slug) => !known.has(slug))
    .map((slug) => getCodexModelInfo(slug) ?? slugOnlyInfo(slug));
  return [...hidden, ...pinned];
}

/** A catalog entry without its catalog-only fields, so callers see one
 * shape whichever source answered. */
function toPlainInfo(entry: CodexCatalogEntry): CodexModelInfo {
  return {
    slug: entry.slug,
    displayName: entry.displayName,
    description: entry.description,
    defaultEffort: entry.defaultEffort,
    supportedEfforts: entry.supportedEfforts,
    upgrade: entry.upgrade,
    serviceTiers: entry.serviceTiers,
  };
}

function slugOnlyInfo(slug: string): CodexModelInfo {
  return {
    slug,
    displayName: slug,
    description: "",
    defaultEffort: null,
    supportedEfforts: [],
    upgrade: null,
    serviceTiers: [],
  };
}

/** The model to repair an invalid slug to: the successor Codex names
 * for it when the running app-server lists that one, else the default,
 * else null and the caller falls back to Reset. Every candidate is one
 * the app-server named, so `turn/start` accepts it. */
export function preferredRepairSlug(badSlug: string | null = null): string | null {
  if (badSlug !== null) {
    const successor = getCodexModelInfo(badSlug)?.upgrade?.model ?? null;
    if (successor !== null && listKnownCodexSlugs().includes(successor)) {
      return successor;
    }
  }
  return defaultCodexModelSlug();
}
