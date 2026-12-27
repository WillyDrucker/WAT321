import https from "node:https";

const TIMEOUT_MS = 10_000;

/** An answer that isn't 200. */
export class HttpError extends Error {
  constructor(
    readonly statusCode: number,
    readonly body: string,
    /** How long the server asks to wait. */
    readonly retryAfterMs?: number
  ) {
    super(`HTTP ${statusCode}: ${body}`);
    this.name = "HttpError";
  }
}

interface GetJsonOptions {
  url: string;
  headers?: Record<string, string>;
  signal?: AbortSignal;
  timeoutMs?: number;
}

/** Asks for JSON. It fails with an `HttpError`, or with an error whose `code` says what became of the
 * connection. */
export function httpGetJson({ url, headers, signal, timeoutMs = TIMEOUT_MS }: GetJsonOptions): Promise<unknown> {
  return new Promise((resolve, reject) => {
    // FRICTION: each request has a connection of its own. One that was kept through a long pause is dead by
    // then, and the next request over it fails.
    const request = https.get(url, { agent: false, headers, signal }, (response) => {
      let body = "";
      // On the stream and not on each piece, or a character that's cut in two gets lost.
      response.setEncoding("utf8");
      response.on("data", (piece: string) => (body += piece));
      response.on("error", reject);
      response.on("end", () => {
        if (response.statusCode !== 200) {
          reject(new HttpError(response.statusCode ?? 0, body, retryAfterMs(response.headers["retry-after"])));
          return;
        }
        try {
          resolve(JSON.parse(body));
        } catch {
          reject(new Error("Invalid JSON in API response"));
        }
      });
    });
    request.on("error", reject);
    const timer = setTimeout(() => request.destroy(Object.assign(new Error("Request timed out"), { code: "ETIMEDOUT" })), timeoutMs);
    request.on("close", () => clearTimeout(timer));
  });
}

/** The header holds seconds or a date. Never less than a second, or a zero would have us ask without end. */
export function retryAfterMs(header: string | undefined): number | undefined {
  if (!header) return undefined;
  const seconds = Number(header);
  const ms = Number.isFinite(seconds) ? seconds * 1_000 : Date.parse(header) - Date.now();
  return Number.isNaN(ms) ? undefined : Math.max(1_000, Math.round(ms));
}
