import { statSync } from "node:fs";
import { type JsonObject, numberIn, objectIn, objectsIn, readJsonObject, textIn } from "../../../engine/json";
import { CODEX_MODELS_CACHE_PATH } from "./codexHome";
import type { CodexModelInfo, CodexModelUpgrade } from "./modelCatalog";

/**
 * The models in Codex's cache file, for as long as no app-server has listed its own. Any Codex on the PC
 * writes over it, so it's only for show and never decides what a session may run.
 */

interface CachedModel {
  info: CodexModelInfo;
  isListed: boolean;
  priority: number;
  contextWindow: number | null;
  /** The part of it that Codex uses, in percent. */
  effectivePct: number | null;
}

/** What was read last. The file is large, mostly instructions, so it's only read again when it changed. */
let kept: { stamp: string; models: CachedModel[] } | null = null;

/** Empty when there's no file, which means that nothing is known. */
function readModels(): CachedModel[] {
  try {
    const { mtimeMs, size } = statSync(CODEX_MODELS_CACHE_PATH);
    const stamp = `${mtimeMs} ${size}`;
    if (kept?.stamp !== stamp) {
      kept = { stamp, models: objectsIn(readJsonObject(CODEX_MODELS_CACHE_PATH), "models").flatMap((row) => modelOf(row) ?? []) };
    }
    return kept.models;
  } catch {
    kept = null;
    return [];
  }
}

function modelOf(row: JsonObject): CachedModel | null {
  const slug = textIn(row, "slug");
  if (slug === null) return null;
  const contextWindow = numberIn(row, "context_window") ?? 0;
  const pct = numberIn(row, "effective_context_window_percent") ?? 0;
  return {
    info: {
      slug,
      displayName: textIn(row, "display_name") ?? slug,
      description: textIn(row, "description") ?? "",
      defaultEffort: textIn(row, "default_reasoning_level"),
      supportedEfforts: objectsIn(row, "supported_reasoning_levels").flatMap((level) => {
        const effort = textIn(level, "effort");
        return effort === null ? [] : [{ effort, description: textIn(level, "description") ?? "" }];
      }),
      upgrade: upgradeOf(objectIn(row, "upgrade")),
      serviceTiers: objectsIn(row, "service_tiers").flatMap((tier) => {
        const id = textIn(tier, "id");
        return id === null ? [] : [{ id, name: textIn(tier, "name") ?? id, description: textIn(tier, "description") ?? "" }];
      }),
    },
    isListed: row.visibility === "list",
    priority: numberIn(row, "priority") ?? 999,
    contextWindow: contextWindow > 0 ? contextWindow : null,
    effectivePct: pct > 0 && pct <= 100 ? pct : null,
  };
}

function upgradeOf(upgrade: JsonObject | null): CodexModelUpgrade | null {
  const model = textIn(upgrade, "model");
  if (model === null) return null;
  const at = Date.parse(textIn(upgrade, "retirement_at") ?? "");
  return { model, retirementAtMs: Number.isNaN(at) ? null : at };
}

export function cacheFileModelInfo(slug: string): CodexModelInfo | null {
  return readModels().find((model) => model.info.slug === slug)?.info ?? null;
}

/** All of them, the hidden ones too. */
export function cacheFileModels(): CodexModelInfo[] {
  return readModels().map((model) => model.info);
}

/** The ones Codex shows, the recommended one first. */
export function cacheFileSelectableModels(): CodexModelInfo[] {
  return readModels()
    .filter((model) => model.isListed)
    .sort((a, b) => a.priority - b.priority)
    .map((model) => model.info);
}

/** Null when the file doesn't say, as after another Codex wrote it. */
export function cacheFileContextWindow(slug: string): { contextWindow: number; effectivePct: number | null } | null {
  const model = readModels().find(({ info }) => info.slug === slug);
  return model === undefined || model.contextWindow === null
    ? null
    : { contextWindow: model.contextWindow, effectivePct: model.effectivePct };
}
