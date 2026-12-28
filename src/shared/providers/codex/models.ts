import { getCodexCatalog, type CodexCatalog, type CodexModelInfo } from "./modelCatalog";
import { cacheFileModelInfo, cacheFileModels, cacheFileSelectableModels } from "./modelsCacheFile";
import { hasUnlistedPin, listUnlistedPins } from "./unlistedModelPins";

/**
 * Questions about Codex's models. The menus take the best answer there is: the app-server's list, then what
 * the user typed in, then Codex's cache file. A turn only takes the list of the app-server that runs it.
 * Without a list nothing is refused.
 */

export interface CodexModelFacts {
  /** What Codex runs when nobody names one. */
  recommended: CodexModelInfo | null;
  describe(slug: string): CodexModelInfo | null;
}

export function factsFrom(catalog: CodexCatalog | null): CodexModelFacts {
  const entries = catalog?.entries ?? [];
  return {
    recommended: entries.find((e) => e.isDefault) ?? null,
    describe: (slug) => entries.find((e) => e.slug === slug) ?? null,
  };
}

export function knownFacts(): CodexModelFacts {
  return { recommended: recommendedCodexModel(), describe: getCodexModelInfo };
}

/** Without an app-server's word it's the first one in the cache file, which has them in that order. */
export function recommendedCodexModel(): CodexModelInfo | null {
  return factsFrom(getCodexCatalog()).recommended ?? listSelectableCodexModels()[0] ?? null;
}

/** Null when nothing describes it. Its name is all there is to show then. */
export function getCodexModelInfo(slug: string): CodexModelInfo | null {
  return factsFrom(getCodexCatalog()).describe(slug) ?? cacheFileModelInfo(slug);
}

/** Hidden ones too. Empty when it couldn't be asked. */
export function listKnownCodexSlugs(): string[] {
  return (getCodexCatalog()?.entries ?? []).map((entry) => entry.slug);
}

/** Also when the user typed it in, and when there's no list to look in. */
export function isKnownCodexModel(slug: string | null): boolean {
  if (!slug || getCodexCatalog() === null) return true;
  return listKnownCodexSlugs().includes(slug) || hasUnlistedPin(slug);
}

/** One that Codex hides, or that the user typed in. */
export function isUnlistedCodexModel(slug: string): boolean {
  const entry = getCodexCatalog()?.entries.find((e) => e.slug === slug);
  return entry?.hidden ?? hasUnlistedPin(slug);
}

export function listSelectableCodexModels(): CodexModelInfo[] {
  const catalog = getCodexCatalog();
  if (catalog === null) return cacheFileSelectableModels();
  return catalog.entries.filter((entry) => !entry.hidden);
}

export function listUnlistedCodexModels(): CodexModelInfo[] {
  const listed = new Set(listKnownCodexSlugs());
  const hidden = (getCodexCatalog()?.entries ?? []).filter((entry) => entry.hidden);
  const pinned = listUnlistedPins()
    .filter((slug) => !listed.has(slug))
    .map((slug) => getCodexModelInfo(slug) ?? slugOnlyInfo(slug));
  return [...hidden, ...pinned];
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

/** What any model has, a hidden one too, for a model that nothing describes. */
export function listCodexEffortLevels(): { effort: string; description: string }[] {
  const levels = new Map<string, string>();
  const models = getCodexCatalog()?.entries ?? cacheFileModels();
  for (const { effort, description } of models.flatMap((m) => m.supportedEfforts)) {
    if (!levels.has(effort)) levels.set(effort, description);
  }
  return [...levels].map(([effort, description]) => ({ effort, description }));
}

/** For a session whose model is gone: the one Codex names in its place, or else the recommended one. */
export function preferredRepairSlug(badSlug: string | null = null): string | null {
  const successor = badSlug === null ? null : getCodexModelInfo(badSlug)?.upgrade?.model;
  if (successor && listKnownCodexSlugs().includes(successor)) return successor;
  return recommendedCodexModel()?.slug ?? null;
}
