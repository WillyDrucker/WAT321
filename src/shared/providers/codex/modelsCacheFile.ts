import { readFileSync, statSync } from "node:fs";
import { CODEX_MODELS_CACHE_PATH } from "./codexHome";
import type { CodexModelInfo, CodexModelUpgrade, CodexServiceTier } from "./modelCatalog";

/**
 * Reads `~/.codex/models_cache.json`, the display fallback behind the
 * live catalog. Constraint: every codex binary on the machine
 * overwrites the file with its own list, so nothing here gates a
 * session. Field names are the file's own snake_case, which
 * `model/list` renames one by one.
 */

interface ReasoningLevelEntry {
  effort: string;
  description?: string;
}

interface ServiceTierEntry {
  id: string;
  name?: string;
  description?: string;
}

/** The file's retirement pointer. `retirement_at` is ISO-8601 where
 * `model/list` sends epoch seconds. */
interface ModelsCacheUpgrade {
  model?: string;
  retirement_at?: string;
}

/** The fields read from an entry, each of the type named or absent. */
interface ModelsCacheEntry {
  slug?: string;
  display_name?: string;
  description?: string;
  default_reasoning_level?: string;
  supported_reasoning_levels: ReasoningLevelEntry[];
  visibility?: string;
  priority?: number;
  upgrade?: ModelsCacheUpgrade | null;
  service_tiers: ServiceTierEntry[];
  context_window?: number;
  effective_context_window_percent?: number;
}

interface ModelsCacheFile {
  models?: unknown;
}

/** The entries as last parsed, with the file's time and size then. */
let kept: { mtimeMs: number; size: number; entries: ModelsCacheEntry[] } | null = null;

function textOf(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

function finiteOf(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

/** The objects of a list that may be anything, each kept only when it
 * carries a non-empty `key`, so one bad row leaves its siblings. */
function rowsWith(value: unknown, key: string): Record<string, unknown>[] {
  if (!Array.isArray(value)) return [];
  return value.filter(
    (row): row is Record<string, unknown> =>
      typeof row === "object" && row !== null && typeof row[key] === "string" && row[key] !== ""
  );
}

/** An entry cut down to the fields read, each checked here at the file
 * boundary. The rest is nearly all of the file, mostly long
 * instruction texts, and is not held. */
function readFields(raw: Record<string, unknown>): ModelsCacheEntry {
  return {
    slug: textOf(raw.slug),
    display_name: textOf(raw.display_name),
    description: textOf(raw.description),
    default_reasoning_level: textOf(raw.default_reasoning_level),
    supported_reasoning_levels: rowsWith(raw.supported_reasoning_levels, "effort").map((row) => ({
      effort: row.effort as string,
      description: textOf(row.description),
    })),
    visibility: textOf(raw.visibility),
    priority: finiteOf(raw.priority),
    upgrade: raw.upgrade as ModelsCacheUpgrade | null | undefined,
    service_tiers: rowsWith(raw.service_tiers, "id").map((row) => ({
      id: row.id as string,
      name: textOf(row.name),
      description: textOf(row.description),
    })),
    context_window: finiteOf(raw.context_window),
    effective_context_window_percent: finiteOf(raw.effective_context_window_percent),
  };
}

/** The file's entries, or an empty list when it is missing or
 * unreadable, which callers read as nothing known, never as nothing
 * valid. Parsed again only when the file's time or size changes. */
function readCacheEntries(): ModelsCacheEntry[] {
  try {
    const { mtimeMs, size } = statSync(CODEX_MODELS_CACHE_PATH);
    if (kept !== null && kept.mtimeMs === mtimeMs && kept.size === size) {
      return kept.entries;
    }
    const parsed = JSON.parse(
      readFileSync(CODEX_MODELS_CACHE_PATH, "utf8")
    ) as ModelsCacheFile;
    const models: unknown[] = Array.isArray(parsed?.models) ? parsed.models : [];
    const entries = models
      .filter((m): m is Record<string, unknown> => typeof m === "object" && m !== null)
      .map(readFields);
    kept = { mtimeMs, size, entries };
    return entries;
  } catch {
    kept = null;
    return [];
  }
}

function upgradeFromCache(
  raw: ModelsCacheUpgrade | null | undefined
): CodexModelUpgrade | null {
  if (typeof raw !== "object" || raw === null) return null;
  if (typeof raw.model !== "string" || raw.model.length === 0) return null;
  const parsed =
    typeof raw.retirement_at === "string" ? Date.parse(raw.retirement_at) : NaN;
  return {
    model: raw.model,
    retirementAtMs: Number.isNaN(parsed) ? null : parsed,
  };
}

function toModelInfo(entry: ModelsCacheEntry): CodexModelInfo | null {
  if (typeof entry.slug !== "string" || entry.slug.length === 0) return null;
  return {
    slug: entry.slug,
    displayName: entry.display_name ?? entry.slug,
    description: entry.description ?? "",
    defaultEffort: entry.default_reasoning_level ?? null,
    supportedEfforts: entry.supported_reasoning_levels.map((e) => ({
      effort: e.effort,
      description: e.description ?? "",
    })),
    upgrade: upgradeFromCache(entry.upgrade),
    serviceTiers: entry.service_tiers.map((t): CodexServiceTier => ({
      id: t.id,
      name: t.name ?? t.id,
      description: t.description ?? "",
    })),
  };
}

/** Info for one slug as the file describes it, or null. */
export function cacheFileModelInfo(slug: string): CodexModelInfo | null {
  const entry = readCacheEntries().find((m) => m.slug === slug);
  return entry === undefined ? null : toModelInfo(entry);
}

/** The models the file marks visible, in the file's own `priority`
 * order so the recommended model lands first. */
export function cacheFileSelectableModels(): CodexModelInfo[] {
  const selectable = readCacheEntries().filter((m) => m.visibility === "list");
  selectable.sort((a, b) => (a.priority ?? 999) - (b.priority ?? 999));
  return selectable
    .map(toModelInfo)
    .filter((m): m is CodexModelInfo => m !== null);
}

/** Every reasoning level any model in the file advertises, with the
 * first description seen for it, in first-seen order. Hidden models
 * count: visibility governs the picker, not what Codex accepts. */
export function cacheFileEffortLevels(): { effort: string; description: string }[] {
  const out: { effort: string; description: string }[] = [];
  const seen = new Set<string>();
  for (const entry of readCacheEntries()) {
    for (const level of entry.supported_reasoning_levels) {
      if (seen.has(level.effort)) continue;
      seen.add(level.effort);
      out.push({ effort: level.effort, description: level.description ?? "" });
    }
  }
  return out;
}

/** A model's raw `context_window` and the share of it Codex treats as
 * usable, as the file states them. Null when the file lacks the slug,
 * as it does once another codex binary has overwritten it, or gives no
 * positive window. A share outside 0 to 100 reads as none. The file's
 * `max_context_window` is a different ceiling and is not read. */
export function cacheFileContextWindow(
  slug: string
): { contextWindow: number; effectivePct: number | null } | null {
  const entry = readCacheEntries().find((m) => m.slug === slug);
  if (entry?.context_window === undefined || entry.context_window <= 0) return null;
  const pct = entry.effective_context_window_percent;
  return {
    contextWindow: entry.context_window,
    effectivePct: pct !== undefined && pct > 0 && pct <= 100 ? pct : null,
  };
}
