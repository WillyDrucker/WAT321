import type { ServeModel } from "./catalog";

/**
 * HTTP transport for the WAT321-managed `opencode serve`, which speaks
 * the OpenCode 2 API behind HTTP Basic auth as user `opencode`. Every
 * call resolves to `{ ok: true, data }` or `{ ok: false, status, error }`
 * and never throws. `serveSessions.ts` builds the session calls on it,
 * and `WAT321_MCP_SERVER/bin/opencode/serveApi.mjs` mirrors both for the
 * MCP runtime.
 */

/** Where the managed server listens and the password it was started
 * with. */
export interface OpenCodeServe {
  url: string;
  password: string;
}

export type ServeResult<T> =
  | { ok: true; data: T }
  | { ok: false; status: number; error: string };

const REQUEST_TIMEOUT_MS = 30_000;

interface ServeRequestOptions {
  body?: unknown;
  timeoutMs?: number;
  /** Aborts the call from outside, on top of its own timeout. */
  signal?: AbortSignal;
}

/** The `message` of an OpenCode error body, else the raw text. */
function errorTextOf(body: string, status: number): string {
  try {
    const parsed = JSON.parse(body) as { message?: unknown };
    if (typeof parsed.message === "string" && parsed.message.length > 0) return parsed.message;
  } catch {
    // not JSON
  }
  return body.length > 0 ? body.slice(0, 500) : `opencode serve returned ${status}`;
}

export async function serveRequest<T>(
  serve: OpenCodeServe,
  method: "GET" | "POST",
  path: string,
  options: ServeRequestOptions = {}
): Promise<ServeResult<T>> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), options.timeoutMs ?? REQUEST_TIMEOUT_MS);
  const onOuterAbort = (): void => controller.abort();
  // A signal that aborted before this call never fires its event.
  if (options.signal?.aborted) controller.abort();
  options.signal?.addEventListener("abort", onOuterAbort);
  try {
    const res = await fetch(`${serve.url}${path}`, {
      method,
      headers: {
        Authorization: `Basic ${Buffer.from(`opencode:${serve.password}`).toString("base64")}`,
        ...(options.body !== undefined ? { "Content-Type": "application/json" } : {}),
      },
      body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
      signal: controller.signal,
    });
    const text = await res.text();
    if (!res.ok) return { ok: false, status: res.status, error: errorTextOf(text, res.status) };
    if (text.length === 0) return { ok: true, data: null as T };
    try {
      return { ok: true, data: JSON.parse(text) as T };
    } catch {
      // A 2xx that is not JSON is some other server on the port.
      return { ok: false, status: res.status, error: "opencode serve answered without JSON" };
    }
  } catch (err) {
    return { ok: false, status: 0, error: err instanceof Error ? err.message : String(err) };
  } finally {
    clearTimeout(timer);
    options.signal?.removeEventListener("abort", onOuterAbort);
  }
}

/** The server's own version, or null when nothing that speaks the
 * OpenCode 2 API answers at the address. */
export async function readServeVersion(
  serve: OpenCodeServe,
  timeoutMs: number
): Promise<ServeResult<string>> {
  const info = await serveRequest<{ version?: unknown }>(serve, "GET", "/api/info", { timeoutMs });
  if (!info.ok) return info;
  return typeof info.data?.version === "string"
    ? { ok: true, data: info.data.version }
    : { ok: false, status: 200, error: "not an OpenCode 2 server" };
}

/** Ask the server to load its working directory: config, providers,
 * agents. Until that settles the lists below read empty. */
export async function loadServeLocation(serve: OpenCodeServe): Promise<boolean> {
  return (await serveRequest(serve, "GET", "/api/location")).ok;
}

/** Have the server rebuild from its config files, which it does not
 * watch. Running sessions carry on from their next step. */
export async function reloadServeConfig(serve: OpenCodeServe): Promise<boolean> {
  return (await serveRequest(serve, "POST", "/api/location/reload")).ok;
}

export async function listServeAgentIds(serve: OpenCodeServe): Promise<string[]> {
  const res = await serveRequest<{ data?: Array<{ id?: unknown }> }>(serve, "GET", "/api/agent");
  if (!res.ok) return [];
  return (res.data?.data ?? []).flatMap((a) => (typeof a.id === "string" ? [a.id] : []));
}

/** A model row carrying everything a route reads, so a row in a shape
 * OpenCode has since changed is skipped instead of crashing a reader. */
function isServeModel(row: unknown): row is ServeModel {
  const m = row as Partial<ServeModel> | null;
  return (
    typeof m?.modelID === "string" &&
    typeof m.providerID === "string" &&
    typeof m.name === "string" &&
    typeof m.limit?.context === "number"
  );
}

export async function listServeModels(serve: OpenCodeServe): Promise<ServeModel[]> {
  const res = await serveRequest<{ data?: unknown[] }>(serve, "GET", "/api/model");
  return res.ok && Array.isArray(res.data?.data) ? res.data.data.filter(isServeModel) : [];
}
