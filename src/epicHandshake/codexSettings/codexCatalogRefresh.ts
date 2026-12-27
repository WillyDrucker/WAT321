import { errorText } from "../../engine/errorText";
import { forgetResolvedCodexCli, resolveCodexCli } from "../../shared/providers/codex/cliResolver";
import {
  catalogAgeMs,
  getCodexCatalog,
  showCodexCatalog,
  type CodexCatalog,
} from "../../shared/providers/codex/modelCatalog";
import { readStoredCatalog } from "../../shared/providers/codex/modelCatalogStore";
import { spawnInitializedAppServer } from "../appServer/appServerBootstrap";
import type { AppServerClient } from "../appServer/appServerClient";
import type { EpicHandshakeLogger } from "../epicHandshakeLogger";
import { askModelList, modelListOf } from "./codexModelList";

/** When to ask Codex for its models again. OpenAI turns models on for an account without an upgrade of Codex,
 * so an answer grows old. */

/** Opening a menu a few times asks once, and a new model still shows soon. */
const FRESH_FOR_MS = 10 * 60_000;

/** Shows what this same Codex said the last time, unless something newer shows. It starts nothing. */
export async function showStoredCatalog(logger: EpicHandshakeLogger): Promise<void> {
  const cli = await resolveCodexCli().catch(() => null);
  const stored = cli === null ? null : readStoredCatalog(cli);
  if (stored === null || catalogAgeMs(stored) >= catalogAgeMs(getCodexCatalog())) return;
  showCodexCatalog(stored);
  logger.info(`[catalog] ${stored.entries.length} models from the last run`);
}

/** Gives the menus a list that isn't old: the one that shows, the stored one, or else a new one. For that it
 * starts an app-server of its own, which takes about two seconds. When it fails, the menus keep theirs. */
export async function ensureCodexCatalog(
  logger: EpicHandshakeLogger,
  opts: { force?: boolean } = {}
): Promise<void> {
  if (opts.force !== true) {
    if (catalogAgeMs(getCodexCatalog()) <= FRESH_FOR_MS) return;
    await showStoredCatalog(logger);
    if (catalogAgeMs(getCodexCatalog()) <= FRESH_FOR_MS) return;
  }

  let client: AppServerClient | null = null;
  try {
    // Looked for again, since an upgraded Codex can have more models.
    forgetResolvedCodexCli();
    const cli = await resolveCodexCli();
    if (cli === null) return;
    client = await spawnInitializedAppServer(logger, "modelList", cli);
    await askModelList(client, logger);
  } catch (err) {
    const reason = errorText(err);
    logger.info(`[catalog] Codex could not be asked for its models: ${reason}`);
  } finally {
    await client?.shutdown(1000).catch(() => {});
  }
}

/** What this app-server says about its models. It's asked again when that's old, or in any case with
 * `force`. Null when it says nothing. */
export async function freshModelListOf(
  client: AppServerClient,
  logger: EpicHandshakeLogger,
  opts: { force?: boolean } = {}
): Promise<CodexCatalog | null> {
  const own = modelListOf(client);
  if (opts.force !== true && catalogAgeMs(own) <= FRESH_FOR_MS) return own;
  return askModelList(client, logger);
}
