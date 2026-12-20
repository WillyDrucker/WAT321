import type { ResolvedCli } from "../../shared/providers/cliResolver";
import {
  claimCodexCatalog,
  setCodexCatalog,
  type CodexCatalogEntry,
  type CodexModelUpgrade,
  type CodexServiceTier,
} from "../../shared/providers/codex/modelCatalog";
import { writePersistedCatalog } from "../../shared/providers/codex/modelCatalogStore";
import {
  forgetUnlistedPin,
  listUnlistedPins,
} from "../../shared/providers/codex/unlistedModelPins";
import type { AppServerClient } from "../appServer/appServerClient";
import type {
  ModelListEntry,
  ModelListParams,
  ModelListResult,
} from "../appServer/protocol";
import type { EpicHandshakeLogger } from "../epicHandshakeLogger";

/**
 * Asks a running app-server for its model list and publishes the answer
 * to the shared catalog. The point is that the app-server describes
 * itself: the shared `models_cache.json` is overwritten by every Codex
 * on the machine and may describe another binary. Hidden models are
 * asked for too. Codex keeps some out of its own picker while still
 * running them, and a session pinned to one must count as valid.
 */

/** Bounds the paging against a server that always returns a cursor. */
const MODEL_LIST_MAX_PAGES = 10;

/** Short, since a sync is never on the turn path and a hung call must
 * not hold a promise open behind the dispatcher. */
const MODEL_LIST_TIMEOUT_MS = 10_000;

/** A non-empty string, or null. Every field of the answer comes
 * through an unchecked cast, so each is narrowed before it is used. */
function asString(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 ? value : null;
}

/** The retirement pointer, when the row carries one. `upgradeInfo` wins
 * over the bare `upgrade` slug, and its date arrives in epoch seconds. */
function upgradeFromRpc(entry: ModelListEntry): CodexModelUpgrade | null {
  const info = entry.upgradeInfo ?? null;
  const model = asString(info?.model) ?? asString(entry.upgrade);
  if (model === null) return null;
  const at = info?.retirementAt;
  const retirementAtMs =
    typeof at === "number" && Number.isFinite(at) && at > 0 ? at * 1000 : null;
  return { model, retirementAtMs };
}

/** Map one RPC row onto a catalog row, or null for a row with no id.
 * The RPC names every field differently from `models_cache.json`. */
function toCatalogEntry(entry: ModelListEntry): CodexCatalogEntry | null {
  if (typeof entry !== "object" || entry === null) return null;
  const slug = asString(entry.id) ?? asString(entry.model);
  if (slug === null) return null;

  // One malformed row is skipped, never allowed to cost the catalog.
  const efforts: { effort: string; description: string }[] = [];
  const advertised = entry.supportedReasoningEfforts;
  if (Array.isArray(advertised)) {
    for (const level of advertised) {
      if (typeof level !== "object" || level === null) continue;
      const effort = asString(level.reasoningEffort);
      if (effort === null) continue;
      efforts.push({ effort, description: asString(level.description) ?? "" });
    }
  }

  const tiers: CodexServiceTier[] = [];
  if (Array.isArray(entry.serviceTiers)) {
    for (const tier of entry.serviceTiers) {
      if (typeof tier !== "object" || tier === null) continue;
      const id = asString(tier.id);
      if (id === null) continue;
      tiers.push({ id, name: asString(tier.name) ?? id, description: asString(tier.description) ?? "" });
    }
  }

  return {
    slug,
    displayName: asString(entry.displayName) ?? slug,
    description: asString(entry.description) ?? "",
    defaultEffort: asString(entry.defaultReasoningEffort),
    supportedEfforts: efforts,
    upgrade: upgradeFromRpc(entry),
    serviceTiers: tiers,
    hidden: entry.hidden === true,
    isDefault: entry.isDefault === true,
  };
}

/** A slug the user typed in is kept only until Codex lists it. */
function forgetPinsNowListed(
  entries: readonly CodexCatalogEntry[],
  logger: EpicHandshakeLogger
): void {
  for (const slug of listUnlistedPins()) {
    if (!entries.some((e) => e.slug === slug)) continue;
    forgetUnlistedPin(slug);
    logger.info(`[catalog] ${slug} is now listed by codex; dropping the typed pin`);
  }
}

/** The sync running on each client, so a second caller joins it. */
const inflight = new WeakMap<AppServerClient, Promise<void>>();

/** Ask an initialized app-server for its models and publish them. A
 * call while one runs on the same client joins it. The client asked
 * last owns the answer, so a slower answer from an earlier client is
 * dropped unseen. Never throws and spawns nothing: on any failure the
 * catalog keeps its last answer and readers fall back to the file. */
export function syncCodexCatalog(
  client: AppServerClient,
  resolved: ResolvedCli | null,
  logger: EpicHandshakeLogger
): Promise<void> {
  const running = inflight.get(client);
  if (running !== undefined) return running;
  const sync = askForModels(client, resolved, logger).finally(() => inflight.delete(client));
  inflight.set(client, sync);
  return sync;
}

async function askForModels(
  client: AppServerClient,
  resolved: ResolvedCli | null,
  logger: EpicHandshakeLogger
): Promise<void> {
  const sourceKey = resolved?.command ?? "codex";
  claimCodexCatalog(client);
  try {
    const entries: CodexCatalogEntry[] = [];
    let cursor: string | undefined;

    for (let page = 0; page < MODEL_LIST_MAX_PAGES; page++) {
      const params: ModelListParams = { includeHidden: true };
      if (cursor !== undefined) params.cursor = cursor;
      const raw = await client.sendRequest(
        "model/list",
        params,
        MODEL_LIST_TIMEOUT_MS
      );
      const result = raw as ModelListResult | undefined;
      if (!result || !Array.isArray(result.data)) break;

      for (const row of result.data) {
        const mapped = toCatalogEntry(row);
        if (mapped !== null) entries.push(mapped);
      }

      const next = result.nextCursor;
      if (typeof next !== "string" || next.length === 0) break;
      cursor = next;
    }

    if (entries.length === 0) {
      // An empty answer is a failure, not a machine with no models.
      logger.warn(
        "[catalog] model/list returned no models; keeping the previous answer"
      );
      return;
    }

    const fetchedAt = Date.now();
    // A dropped answer also skips the pin cleanup and the saved copy,
    // which would otherwise describe a binary no longer asked.
    if (!setCodexCatalog(entries, fetchedAt, client)) {
      logger.info("[catalog] model/list answer arrived after a newer request; dropped");
      return;
    }
    forgetPinsNowListed(entries, logger);

    // Saved under this binary's identity, so the next window's picker
    // is right before any prompt runs.
    if (resolved !== null) {
      writePersistedCatalog(resolved.command, resolved.version, entries, fetchedAt);
    }

    const dflt = entries.find((e) => e.isDefault)?.slug ?? "none";
    const hidden = entries.filter((e) => e.hidden).length;
    logger.info(
      `[catalog] model/list: ${entries.length} models from ${sourceKey} (default=${dflt}, hidden=${hidden})`
    );
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    logger.info(
      `[catalog] model/list unavailable (${msg}); falling back to models_cache.json`
    );
  }
}
