import { createServer } from "node:net";
import {
  LOCAL_PROVIDER_ID,
  type ServeModel,
} from "../../shared/providers/opencode/catalog";
import { WAT321_RESEARCH_AGENT } from "../../shared/providers/opencode/configBuilder";
import {
  listServeAgentIds,
  listServeModels,
  loadServeLocation,
  readServeVersion,
  type OpenCodeServe,
} from "../../shared/providers/opencode/serveClient";

/**
 * The network probes `openCodeServeManager.ts` needs around a spawn: an
 * OS-allocated port before, and two readiness steps after. The server
 * answers its info route as soon as it listens, and only later finishes
 * loading the config that names our agent and the local model.
 */

/** Per-probe abort budget. A stalled fetch must not pin a readiness
 * wait past its deadline, or a hung connection during spawn would
 * freeze `reconcile()` and block the pending-inputs drain. */
const PROBE_TIMEOUT_MS = 1500;
const PROBE_INTERVAL_MS = 250;

const pause = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

/** Ask the OS for an ephemeral port. Returns 0 on failure (caller
 * surfaces the error). Static defaults race when two VS Code
 * instances activate simultaneously - both see the port free, both
 * try to bind, second crashes. Kernel allocation removes the race. */
export async function pickEphemeralPort(): Promise<number> {
  return new Promise((resolve) => {
    const server = createServer();
    server.once("error", () => resolve(0));
    server.once("listening", () => {
      const addr = server.address();
      const port = typeof addr === "object" && addr ? addr.port : 0;
      server.close(() => resolve(port));
    });
    try {
      server.listen(0, "127.0.0.1");
    } catch {
      resolve(0);
    }
  });
}

type ServeReadiness =
  | { state: "ready"; version: string }
  /** Something answered on the port without the OpenCode 2 info route. */
  | { state: "unsupported" }
  | { state: "silent" };

/** Poll the server's info route until it reports a version, the
 * deadline passes, or `alive` says the process is gone. */
export async function waitForServe(
  serve: OpenCodeServe,
  timeoutMs: number,
  alive: () => boolean = () => true
): Promise<ServeReadiness> {
  const deadline = Date.now() + timeoutMs;
  let answered = false;
  while (alive() && Date.now() < deadline) {
    const version = await readServeVersion(serve, PROBE_TIMEOUT_MS);
    if (version.ok) return { state: "ready", version: version.data };
    if (version.status > 0) answered = true;
    await pause(PROBE_INTERVAL_MS);
  }
  return answered ? { state: "unsupported" } : { state: "silent" };
}

/** Wait for the server to finish loading its working directory, then
 * return its model list. Loaded means the research agent is registered
 * and, when a local endpoint is configured, the local model is listed.
 * Cloud models are not waited on: OpenCode fetches that list itself and
 * an offline machine must still reach its local LLM. Null when the
 * config never shows up, which is also how a config OpenCode cannot
 * parse reads, or when `alive` says the process is gone. */
export async function waitForServeConfig(
  serve: OpenCodeServe,
  expectLocalModel: boolean,
  timeoutMs: number,
  alive: () => boolean = () => true
): Promise<ServeModel[] | null> {
  await loadServeLocation(serve);
  const deadline = Date.now() + timeoutMs;
  while (alive() && Date.now() < deadline) {
    if ((await listServeAgentIds(serve)).includes(WAT321_RESEARCH_AGENT)) {
      const models = await listServeModels(serve);
      if (!expectLocalModel || models.some((m) => m.providerID === LOCAL_PROVIDER_ID)) {
        return models;
      }
    }
    await pause(PROBE_INTERVAL_MS);
  }
  return null;
}
