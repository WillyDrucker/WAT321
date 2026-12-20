import {
  forgetResolvedCodexCli,
  peekResolvedCodexCli,
  resolveCodexCli,
} from "../../shared/providers/codex/cliResolver";
import {
  codexCatalogAgeMs,
  codexCatalogAnsweredBy,
  setCodexCatalog,
} from "../../shared/providers/codex/modelCatalog";
import { readPersistedCatalog } from "../../shared/providers/codex/modelCatalogStore";
import { spawnInitializedAppServer } from "../appServer/appServerBootstrap";
import type { AppServerClient } from "../appServer/appServerClient";
import { syncCodexCatalog } from "./codexCatalogSync";
import type { EpicHandshakeLogger } from "../epicHandshakeLogger";

/**
 * When to ask Codex for its model list again, and how to ask with no
 * prompt in flight. The backend decides per account which models a
 * binary may list and can switch one on with no upgrade, so an answer
 * ages: a picker re-asks once it is old, the refresh row re-asks on
 * demand, and a dispatch re-asks before a decision that reads it.
 * The RPC mapping itself lives in `codexCatalogSync.ts`.
 */

/** How long an answer counts as fresh. Long enough that reopening the
 * picker a few times costs one spawn, short enough that a model
 * switched on for the account shows up soon. */
const CATALOG_FRESH_FOR_MS = 10 * 60 * 1000;

/** Fill the catalog from the copy this same binary saved on an earlier
 * run, and spawn nothing. The copy counts only when both the command
 * and the exact version line match, so an upgraded or swapped binary
 * is a miss, never a wrong answer. A miss changes nothing. */
export async function hydrateCodexCatalog(
  logger: EpicHandshakeLogger
): Promise<void> {
  try {
    const resolved = await resolveCodexCli();
    if (resolved === null) return;
    const persisted = readPersistedCatalog(resolved.command, resolved.version);
    if (persisted === null) return;
    // A fresher answer already in memory stays. Only a newer copy,
    // as a sibling window can leave, is worth taking over it.
    const memoryAgeMs = codexCatalogAgeMs();
    const sidecarAgeMs =
      persisted.fetchedAt > 0
        ? Math.max(0, Date.now() - persisted.fetchedAt)
        : Number.POSITIVE_INFINITY;
    if (Number.isFinite(memoryAgeMs) && sidecarAgeMs >= memoryAgeMs) return;
    setCodexCatalog(persisted.entries, persisted.fetchedAt);
    logger.info(
      `[catalog] hydrated ${persisted.entries.length} models from sidecar for ${resolved.version}`
    );
  } catch {
    // best-effort
  }
}

/** A fresh catalog before the user sees a list of models, cheapest
 * first: memory, then this binary's saved copy, then a short-lived
 * app-server asked only for `model/list`, about two seconds, at most
 * once per `CATALOG_FRESH_FOR_MS` of picker use. That probe is the one
 * codex spawn outside a dispatch, on purpose: the user asked what models
 * exist. It leaves the dispatcher's client and idle timer alone. Never
 * throws: on failure the catalog keeps its last answer and the picker
 * falls back to the cache file. */
export async function ensureCodexCatalog(
  logger: EpicHandshakeLogger,
  opts: { force?: boolean } = {}
): Promise<void> {
  const force = opts.force === true;
  if (!force) {
    if (codexCatalogAgeMs() <= CATALOG_FRESH_FOR_MS) return;
    await hydrateCodexCatalog(logger);
    if (codexCatalogAgeMs() <= CATALOG_FRESH_FOR_MS) return;
  }

  let client: AppServerClient | null = null;
  try {
    // The binaries are probed again: a Codex upgraded since activation
    // lists models the older one cannot, and the user just asked what
    // exists.
    forgetResolvedCodexCli();
    const resolved = await resolveCodexCli();
    if (resolved === null) return;
    logger.info(
      force
        ? "[catalog] refresh requested, asking codex directly for its models"
        : "[catalog] no fresh answer, asking codex directly for its models"
    );
    client = await spawnInitializedAppServer(logger, "catalogProbe", resolved);
    await syncCodexCatalog(client, resolved, logger);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    logger.info(`[catalog] direct probe failed (${msg}), using file fallback`);
  } finally {
    // The probe child exists for this one request.
    try {
      await client?.shutdown(1000);
    } catch {
      // best-effort
    }
  }
}

/** The picker's refresh row: ask again whatever the age of the answer. */
export function refreshCodexCatalog(logger: EpicHandshakeLogger): Promise<void> {
  return ensureCodexCatalog(logger, { force: true });
}

/** Bring the catalog up to date on the dispatcher's own client before
 * a decision that reads it: a session about to be born on Codex's
 * recommendation, or a turn about to be refused over an unlisted slug.
 * Joins a sync already running, else asks again unless the catalog
 * holds this client's own recent answer. A probe's answer or a saved
 * copy does not count, since the decision is the dispatching binary's.
 * Spawns nothing and never throws. */
export async function freshenCodexCatalog(
  client: AppServerClient,
  logger: EpicHandshakeLogger,
  opts: { force?: boolean } = {}
): Promise<void> {
  const ownAnswerFresh =
    codexCatalogAnsweredBy(client) && codexCatalogAgeMs() <= CATALOG_FRESH_FOR_MS;
  if (opts.force !== true && ownAnswerFresh) return;
  await syncCodexCatalog(client, peekResolvedCodexCli() ?? null, logger);
}
