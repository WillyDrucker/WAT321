/**
 * What an app-server says about its models, and the answer that the menus show. FRICTION: every Codex on the
 * PC writes its own list over `~/.codex/models_cache.json`, so that file can be about one the bridge never
 * runs. Only a running app-server speaks for itself.
 */

/** A model OpenAI takes out of service, and the one Codex recommends in its place. */
export interface CodexModelUpgrade {
  model: string;
  retirementAtMs: number | null;
}

/** A speed above standard. `turn/start` takes the `id`, and the user sees the `name`. */
export interface CodexServiceTier {
  id: string;
  name: string;
  description: string;
}

/** It has no context window, since `model/list` names none either. */
export interface CodexModelInfo {
  slug: string;
  displayName: string;
  description: string;
  defaultEffort: string | null;
  supportedEfforts: { effort: string; description: string }[];
  upgrade: CodexModelUpgrade | null;
  serviceTiers: CodexServiceTier[];
}

/** The cache file doesn't say which one is the default. */
export interface CodexCatalogEntry extends CodexModelInfo {
  hidden: boolean;
  isDefault: boolean;
}

/** `fetchedAt` is 0 when nobody knows how old it is. A server that lists nothing has failed, so it's never
 * empty. */
export interface CodexCatalog {
  entries: readonly CodexCatalogEntry[];
  fetchedAt: number;
}

let shown: CodexCatalog | null = null;
let newestRequest = 0;

/** Null while no app-server has answered. */
export function getCodexCatalog(): CodexCatalog | null {
  return shown;
}

export function showCodexCatalog(catalog: CodexCatalog): void {
  shown = catalog;
}

/** Say so before the request, and give the answer to what comes back. Only the newest request counts, so a
 * slow answer from an app-server that was replaced changes nothing. */
export function expectCodexCatalog(): (answer: CodexCatalog) => boolean {
  const request = ++newestRequest;
  return (answer) => {
    if (request !== newestRequest) return false;
    showCodexCatalog(answer);
    return true;
  };
}

/** Any answer that's still on its way doesn't count either. */
export function clearCodexCatalog(): void {
  shown = null;
  newestRequest++;
}

/** Infinity without one and for one of unknown age, so it's always too old. */
export function catalogAgeMs(catalog: CodexCatalog | null): number {
  if (catalog === null || catalog.fetchedAt <= 0) return Number.POSITIVE_INFINITY;
  return Math.max(0, Date.now() - catalog.fetchedAt);
}
