import { extensionVersion } from "../../engine/extensionManifest";
import type { ResolvedCli } from "../../shared/providers/cliResolver";
import type { EpicHandshakeLogger } from "../epicHandshakeLogger";
import { AppServerClient } from "./appServerClient";

/** Starts a `codex app-server` and introduces WAT321 to it. `name` stands before its lines in the log. */
export async function spawnInitializedAppServer(
  logger: EpicHandshakeLogger,
  name: string,
  cli: ResolvedCli
): Promise<AppServerClient> {
  const startedAt = Date.now();
  // The Codex that runs in place of a broken one can know fewer models, so the log says it.
  if (cli.passedOver !== undefined) logger.warn(`[${name}] ${cli.passedOver}, so the ${cli.source} one runs instead`);
  const client = new AppServerClient(logger, name, cli);
  client.spawn();
  try {
    await client.sendRequest("initialize", {
      clientInfo: { name: "wat321_bridge", title: "WAT321 Epic Handshake", version: extensionVersion() },
      capabilities: { experimentalApi: false, optOutNotificationMethods: [] },
    });
  } catch (error) {
    // Nobody else knows of it yet, so it would go on running.
    client.forceKill();
    throw error;
  }
  client.sendNotification("initialized", {});
  logger.info(`[${name}] app-server is ready after ${Date.now() - startedAt}ms`);
  return client;
}
