import { isJsonObject, numberIn, objectIn, objectsIn, parseJson, textIn, type JsonObject } from "../../../engine/json";
import type { ServeModel } from "./catalog";

/**
 * HTTP to the `opencode serve` that WAT321 runs. It speaks the API of OpenCode 2 and asks for the password
 * it was started with. A call never throws, it returns what went wrong.
 */

export interface OpenCodeServe {
  url: string;
  password: string;
}

export type ServeResult<T> = { ok: true; data: T } | ServeFailure;

interface ServeFailure {
  ok: false;
  /** The HTTP status, or 0 when no answer came. */
  status: number;
  error: string;
}

/** What ends a call from outside: the caller gave up, or has no more time. */
export interface ServeLimits {
  signal?: AbortSignal;
  timeoutMs?: number;
}

const LONGEST_CALL_MS = 30_000;
/** The connection was never made, so nothing went out. */
const NOT_CONNECTED = /ECONNREFUSED|ENOTFOUND|EHOSTUNREACH/;

/** False when a failed call certainly changed nothing on the server. */
export function mayHaveArrived({ status, error }: ServeFailure): boolean {
  return (status === 0 && !NOT_CONNECTED.test(error)) || (status >= 200 && status < 300);
}

export function authorizationOf(serve: OpenCodeServe): string {
  return `Basic ${Buffer.from(`opencode:${serve.password}`).toString("base64")}`;
}

/** Returns the object the server answers with, empty when it answers with none. */
export async function serveRequest(
  serve: OpenCodeServe,
  method: "GET" | "POST",
  path: string,
  { body, signal, timeoutMs = LONGEST_CALL_MS }: ServeLimits & { body?: JsonObject } = {}
): Promise<ServeResult<JsonObject>> {
  const controller = new AbortController();
  const stop = (): void => controller.abort();
  const timer = setTimeout(stop, Math.min(timeoutMs, LONGEST_CALL_MS));
  // One that was aborted already never says so again.
  if (signal?.aborted) stop();
  signal?.addEventListener("abort", stop);
  try {
    const response = await fetch(`${serve.url}${path}`, {
      method,
      headers: { Authorization: authorizationOf(serve), ...(body && { "Content-Type": "application/json" }) },
      body: body && JSON.stringify(body),
      signal: controller.signal,
    });
    const text = await response.text();
    const answer = text === "" ? {} : parseJson(text);
    const data = isJsonObject(answer) ? answer : {};
    if (!response.ok) {
      const error = textIn(data, "message") ?? (text.slice(0, 500) || `opencode serve returned ${response.status}`);
      return { ok: false, status: response.status, error };
    }
    // Something else listens there.
    if (answer === undefined) return { ok: false, status: response.status, error: "opencode serve answered without JSON" };
    return { ok: true, data };
  } catch (err) {
    return { ok: false, status: 0, error: reasonOf(err) };
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", stop);
  }
}

/** `fetch` only says that it failed. The cause has the code, such as ECONNREFUSED. */
function reasonOf(err: unknown): string {
  if (!(err instanceof Error)) return String(err);
  const code = isJsonObject(err.cause) ? textIn(err.cause, "code") : null;
  return code === null ? err.message : `${err.message} (${code})`;
}

/** The server's version. Something else on the address fails. */
export async function readServeVersion(serve: OpenCodeServe, timeoutMs: number): Promise<ServeResult<string>> {
  const info = await serveRequest(serve, "GET", "/api/info", { timeoutMs });
  if (!info.ok) return info;
  const version = textIn(info.data, "version");
  return version === null ? { ok: false, status: 200, error: "not an OpenCode 2 server" } : { ok: true, data: version };
}

/** Has the server load its folder: its config, providers and agents. Until then both lists are empty. */
export async function loadServeLocation(serve: OpenCodeServe): Promise<boolean> {
  return (await serveRequest(serve, "GET", "/api/location")).ok;
}

/** Has the server read its config files again, which it doesn't watch. Running turns go on. */
export async function reloadServeConfig(serve: OpenCodeServe): Promise<boolean> {
  return (await serveRequest(serve, "POST", "/api/location/reload")).ok;
}

export async function listServeAgentIds(serve: OpenCodeServe): Promise<string[]> {
  const agents = await serveRequest(serve, "GET", "/api/agent");
  return agents.ok ? objectsIn(agents.data, "data").flatMap((agent) => textIn(agent, "id") ?? []) : [];
}

export async function listServeModels(serve: OpenCodeServe): Promise<ServeModel[]> {
  const models = await serveRequest(serve, "GET", "/api/model");
  return models.ok ? objectsIn(models.data, "data").flatMap((model) => serveModel(model) ?? []) : [];
}

function serveModel(model: JsonObject): ServeModel | null {
  const [modelID, providerID, name] = ["modelID", "providerID", "name"].map((key) => textIn(model, key));
  const limit = objectIn(model, "limit");
  const context = numberIn(limit, "context");
  if (modelID === null || providerID === null || name === null || context === null) return null;
  return {
    modelID,
    providerID,
    name,
    enabled: model.enabled === true,
    status: textIn(model, "status") ?? "",
    limit: { context, input: numberIn(limit, "input") ?? undefined },
  };
}
