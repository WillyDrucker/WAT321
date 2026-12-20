import https from "node:https";

import { REQUEST_TIMEOUT_MS } from "./pollingTimings";
import { HttpError } from "./httpError";

interface HttpGetJsonOptions {
  url: string;
  headers: Record<string, string>;
  /** Overrides `REQUEST_TIMEOUT_MS`. */
  timeoutMs?: number;
  /** The caller keeps the controller, so it can abort the request from
   * outside, as on dispose. */
  abortController: AbortController;
  /** Builds the error for a non-200 response from its status, body, and
   * headers, which is where a `Retry-After` is read. Without it a plain
   * Error with the status line is thrown. */
  onNon200?: (
    statusCode: number,
    body: string,
    headers: Record<string, string | string[] | undefined>
  ) => HttpError;
}

/**
 * An HTTPS GET that resolves parsed JSON. It rejects with the raw Error
 * on a network failure, `Error("Request timed out")`, `Error("Aborted")`,
 * an `HttpError` (or the `onNon200` result) on a non-200 response, and
 * `Error("Invalid JSON in API response")`.
 */
export function httpGetJson<T>(options: HttpGetJsonOptions): Promise<T> {
  const timeoutMs = options.timeoutMs ?? REQUEST_TIMEOUT_MS;

  return new Promise<T>((resolve, reject) => {
    const { signal } = options.abortController;

    const timeout = setTimeout(() => {
      request.destroy();
      reject(new Error("Request timed out"));
    }, timeoutMs);

    if (signal.aborted) {
      clearTimeout(timeout);
      reject(new Error("Aborted"));
      return;
    }

    const onAbort = () => {
      clearTimeout(timeout);
      request.destroy();
      reject(new Error("Aborted"));
    };
    signal.addEventListener("abort", onAbort);

    const request = https.request(
      options.url,
      {
        method: "GET",
        // A new connection per request. Constraint: a keep-alive socket
        // reused after a long idle fails with a spurious reset or
        // timeout.
        agent: false,
        headers: options.headers,
      },
      (response) => {
        // Decoding the stream, and not each chunk, keeps a character
        // split across two chunks whole.
        response.setEncoding("utf8");
        let data = "";
        response.on("data", (chunk: string) => (data += chunk));
        response.on("end", () => {
          clearTimeout(timeout);
          signal.removeEventListener("abort", onAbort);

          const statusCode = response.statusCode ?? 0;
          if (statusCode === 200) {
            try {
              resolve(JSON.parse(data) as T);
            } catch {
              reject(new Error("Invalid JSON in API response"));
            }
            return;
          }

          if (options.onNon200) {
            reject(options.onNon200(statusCode, data, response.headers));
          } else {
            reject(new Error(`HTTP ${statusCode}: ${data}`));
          }
        });
      }
    );

    request.on("error", (error) => {
      clearTimeout(timeout);
      signal.removeEventListener("abort", onAbort);
      reject(error);
    });
    request.end();
  });
}
