import { errorText } from "../../engine/errorText";
import { isJsonObject, numberIn, objectIn, objectsIn, textIn, type JsonObject } from "../../engine/json";
import {
  expectCodexCatalog,
  type CodexCatalog,
  type CodexCatalogEntry,
  type CodexModelUpgrade,
} from "../../shared/providers/codex/modelCatalog";
import { storeCatalog } from "../../shared/providers/codex/modelCatalogStore";
import { forgetUnlistedPin, listUnlistedPins } from "../../shared/providers/codex/unlistedModelPins";
import type { AppServerClient } from "../appServer/appServerClient";
import type { ModelListParams } from "../appServer/protocol";
import type { EpicHandshakeLogger } from "../epicHandshakeLogger";

/**
 * Asks an app-server which models it runs. Its answer decides its own turns, fills the menus and is stored
 * for the next window. The account and the Codex that runs decide what's in it.
 */

/** A server that always names a next page would never end. */
const MOST_PAGES = 10;
const TIMEOUT_MS = 10_000;

const answers = new WeakMap<AppServerClient, CodexCatalog>();
const running = new WeakMap<AppServerClient, Promise<CodexCatalog | null>>();

/** What this app-server said last, or null when it hasn't yet. */
export function modelListOf(client: AppServerClient): CodexCatalog | null {
  return answers.get(client) ?? null;
}

/** Asks, or joins a request that's on its way. It gives this app-server's last answer, also when this request
 * fails, and null when there never was one. */
export function askModelList(client: AppServerClient, logger: EpicHandshakeLogger): Promise<CodexCatalog | null> {
  let request = running.get(client);
  if (request === undefined) {
    request = askAndPublish(client, logger)
      .catch((error: unknown) => {
        logger.info(`[catalog] no model list from ${client.cli.command}: ${errorText(error)}`);
      })
      .then(() => modelListOf(client))
      .finally(() => running.delete(client));
    running.set(client, request);
  }
  return request;
}

async function askAndPublish(client: AppServerClient, logger: EpicHandshakeLogger): Promise<void> {
  const showInMenus = expectCodexCatalog();
  const entries = await requestEntries(client);
  if (entries.length === 0) throw new Error("the answer names no models");
  const catalog: CodexCatalog = { entries, fetchedAt: Date.now() };
  answers.set(client, catalog);
  if (!showInMenus(catalog)) {
    logger.info("[catalog] a newer request was made meanwhile, so the menus keep that one's answer");
    return;
  }
  storeCatalog(client.cli, catalog);
  forgetPinsNowListed(entries, logger);
  const recommended = entries.find((entry) => entry.isDefault)?.slug ?? "none";
  logger.info(`[catalog] ${entries.length} models from ${client.cli.command}, ${recommended} recommended`);
}

async function requestEntries(client: AppServerClient): Promise<CodexCatalogEntry[]> {
  const entries: CodexCatalogEntry[] = [];
  let cursor: string | null = null;
  for (let page = 0; page < MOST_PAGES; page++) {
    const params: ModelListParams = { includeHidden: true, ...(cursor === null ? {} : { cursor }) };
    const answer = await client.sendRequest("model/list", params, TIMEOUT_MS);
    if (!isJsonObject(answer)) break;
    entries.push(...objectsIn(answer, "data").map(toCatalogEntry).filter((entry) => entry !== null));
    cursor = textIn(answer, "nextCursor");
    if (cursor === null) break;
  }
  return entries;
}

/** A model the user typed in is only kept until Codex lists it. */
function forgetPinsNowListed(entries: readonly CodexCatalogEntry[], logger: EpicHandshakeLogger): void {
  for (const slug of listUnlistedPins()) {
    if (!entries.some((entry) => entry.slug === slug)) continue;
    forgetUnlistedPin(slug);
    logger.info(`[catalog] Codex lists ${slug} now, so it's no longer kept as typed in`);
  }
}

/** Null for a row that names no model. FRICTION: Codex calls the same things by other names in its cache
 * file, and only the file has the context window, and only this answer the recommended model. */
function toCatalogEntry(row: JsonObject): CodexCatalogEntry | null {
  const slug = textIn(row, "id") ?? textIn(row, "model");
  if (slug === null) return null;
  return {
    slug,
    displayName: textIn(row, "displayName") ?? slug,
    description: textIn(row, "description") ?? "",
    defaultEffort: textIn(row, "defaultReasoningEffort"),
    supportedEfforts: objectsIn(row, "supportedReasoningEfforts").flatMap((level) => {
      const effort = textIn(level, "reasoningEffort");
      return effort === null ? [] : [{ effort, description: textIn(level, "description") ?? "" }];
    }),
    upgrade: upgradeOf(row),
    serviceTiers: objectsIn(row, "serviceTiers").flatMap((tier) => {
      const id = textIn(tier, "id");
      return id === null ? [] : [{ id, name: textIn(tier, "name") ?? id, description: textIn(tier, "description") ?? "" }];
    }),
    hidden: row.hidden === true,
    isDefault: row.isDefault === true,
  };
}

/** What follows a model that OpenAI retires, and when. The date comes in seconds. */
function upgradeOf(row: JsonObject): CodexModelUpgrade | null {
  const info = objectIn(row, "upgradeInfo");
  const model = textIn(info, "model") ?? textIn(row, "upgrade");
  if (model === null) return null;
  const retiresAt = numberIn(info, "retirementAt");
  return { model, retirementAtMs: retiresAt ? retiresAt * 1_000 : null };
}
