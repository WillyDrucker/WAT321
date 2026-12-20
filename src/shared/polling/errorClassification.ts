import { HttpError } from "./httpError";

/**
 * Error classifiers both usage services share, since Claude and Codex
 * fail in the same network and HTTP shapes: the transient-network test,
 * the Retry-After parser, and the one-line server message.
 */

/** Network failures that are absorbed quietly and show as "offline"
 * only after `NETWORK_ERROR_ABSORPTION_THRESHOLD` in a row: a stale
 * socket after idle, a brief DNS failure, a reset from a middlebox. */
const NETWORK_ERROR_PATTERNS = [
  "ENOTFOUND",
  "ETIMEDOUT",
  "EAI_AGAIN",
  "ECONNRESET",
  "ECONNREFUSED",
  "Request timed out",
];

export function isNetworkError(message: string): boolean {
  return NETWORK_ERROR_PATTERNS.some((p) => message.includes(p));
}

/** A `Retry-After` header, in seconds or as an HTTP date, in ms.
 * Undefined when missing or unreadable, and the caller then uses its
 * own backoff. Never under one second, so a zero or negative value
 * cannot turn into a tight retry loop. */
export function parseRetryAfterMs(value: string | undefined): number | undefined {
  if (!value) return undefined;

  const seconds = Number(value);
  if (Number.isFinite(seconds) && seconds >= 0) {
    return Math.max(1_000, Math.round(seconds * 1_000));
  }

  const retryAt = Date.parse(value);
  if (Number.isNaN(retryAt)) return undefined;
  return Math.max(1_000, retryAt - Date.now());
}

/** Names for the status codes a usage service can meet: the standard
 * ones, and Cloudflare's 52x and 530, since both providers sit behind
 * Cloudflare and its error page passes those codes through. */
const HTTP_STATUS_NAMES: Readonly<Record<number, string>> = {
  400: "Bad Request",
  401: "Unauthorized",
  403: "Forbidden",
  404: "Not Found",
  408: "Request Timeout",
  409: "Conflict",
  410: "Gone",
  413: "Payload Too Large",
  422: "Unprocessable Entity",
  425: "Too Early",
  429: "Too Many Requests",
  500: "Internal Server Error",
  501: "Not Implemented",
  502: "Bad Gateway",
  503: "Service Unavailable",
  504: "Gateway Timeout",
  520: "Web Server Unknown Error",
  521: "Web Server Is Down",
  522: "Connection Timed Out",
  523: "Origin Is Unreachable",
  524: "A Timeout Occurred",
  530: "Origin DNS Error",
};

/** What each status usually means for the user, shown after its name.
 * A 429 reads as an outage along with the 5xx family, since an absurd
 * `Retry-After` from a failing edge leaves the user just as stuck. The
 * 52x codes name the CDN, so the user can tell the fault is upstream of
 * the provider. */
const HTTP_STATUS_HINTS: Readonly<Record<number, string>> = {
  400: "malformed request",
  408: "request timed out",
  413: "request too large",
  422: "invalid request body",
  429: "possible API outage",
  500: "possible API outage",
  502: "possible API outage",
  503: "possible API outage",
  504: "possible API outage",
  520: "CDN connectivity issue",
  521: "CDN origin offline",
  522: "CDN origin timeout",
  523: "CDN origin unreachable",
  524: "CDN origin timeout",
  530: "CDN DNS issue",
};

/** A one-line summary of an `HttpError` for a tooltip: the message
 * field of a JSON body (`error.message`, `message`, or `detail`), else
 * `HTTP {code} {name} ({hint})`. A raw body is never returned, since an
 * edge error page is HTML. Undefined for anything but an `HttpError`. */
export function extractServerMessage(error: unknown): string | undefined {
  if (!(error instanceof HttpError)) return undefined;
  const code = error.statusCode;

  try {
    const parsed = JSON.parse(error.body) as Record<string, unknown>;
    const nested = parsed.error as Record<string, unknown> | undefined;
    if (nested && typeof nested.message === "string") {
      return `HTTP ${code}: ${nested.message}`;
    }
    if (typeof parsed.message === "string") {
      return `HTTP ${code}: ${parsed.message}`;
    }
    if (typeof parsed.detail === "string") {
      return `HTTP ${code}: ${parsed.detail}`;
    }
  } catch {
    // Not JSON, so the body is dropped.
  }

  const name = HTTP_STATUS_NAMES[code];
  const hint = HTTP_STATUS_HINTS[code];
  const base = name ? `HTTP ${code} ${name}` : `HTTP ${code}`;
  return hint ? `${base} (${hint})` : base;
}
