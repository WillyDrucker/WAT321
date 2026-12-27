import { createServer } from "node:net";
import { LOCAL_PROVIDER_ID, type ServeModel } from "../../shared/providers/opencode/catalog";
import { WAT321_RESEARCH_AGENT } from "../../shared/providers/opencode/configBuilder";
import {
  listServeAgentIds,
  listServeModels,
  loadServeLocation,
  readServeVersion,
  type OpenCodeServe,
} from "../../shared/providers/opencode/serveClient";

/** A new server answers as soon as it listens, and only later has its config loaded. So there are two waits. */

/** Short, so a question that hangs doesn't use up the whole wait. */
const PROBE_TIMEOUT_MS = 1_500;
const PROBE_PAUSE_MS = 250;

const pause = (ms: number): Promise<void> => new Promise((done) => setTimeout(done, ms));

/** A free port, or 0 when there's none. The system picks it, since two windows that start together would both
 * find the same one free. */
export function pickEphemeralPort(): Promise<number> {
  return new Promise((resolve) => {
    const server = createServer();
    server.once("error", () => resolve(0));
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      server.close(() => resolve(typeof address === "object" && address !== null ? address.port : 0));
    });
  });
}

type ServeReadiness =
  | { state: "ready"; version: string }
  /** Something answered, but not the way OpenCode 2 does. */
  | { state: "unsupported" }
  | { state: "silent" };

/** Waits until the server says its version. `isAlive` ends the wait early. */
export async function waitForServe(
  serve: OpenCodeServe,
  timeoutMs: number,
  isAlive: () => boolean
): Promise<ServeReadiness> {
  const deadline = Date.now() + timeoutMs;
  let hasAnswered = false;
  while (isAlive() && Date.now() < deadline) {
    const version = await readServeVersion(serve, PROBE_TIMEOUT_MS);
    if (version.ok) return { state: "ready", version: version.data };
    if (version.status > 0) hasAnswered = true;
    await pause(PROBE_PAUSE_MS);
  }
  return { state: hasAnswered ? "unsupported" : "silent" };
}

/** Waits until the server has our agent, and the local model if there is one, and returns its models. Those in
 * the cloud aren't waited for, since the local one has to work without internet. Null when they never come,
 * such as for a config OpenCode can't read. */
export async function waitForServeConfig(
  serve: OpenCodeServe,
  hasLocalModel: boolean,
  timeoutMs: number,
  isAlive: () => boolean = () => true
): Promise<ServeModel[] | null> {
  await loadServeLocation(serve);
  const deadline = Date.now() + timeoutMs;
  while (isAlive() && Date.now() < deadline) {
    if ((await listServeAgentIds(serve)).includes(WAT321_RESEARCH_AGENT)) {
      const models = await listServeModels(serve);
      if (!hasLocalModel || models.some(({ providerID }) => providerID === LOCAL_PROVIDER_ID)) return models;
    }
    await pause(PROBE_PAUSE_MS);
  }
  return null;
}
