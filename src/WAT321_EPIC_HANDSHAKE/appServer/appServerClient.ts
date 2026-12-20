import type { LaunchableCli } from "../../shared/providers/cliProcess";
import { AppServerProcess } from "./appServerProcess";
import type { EpicHandshakeLogger } from "../epicHandshakeLogger";
import {
  JsonRpcDispatch,
  type ClientDisposable,
  type NotificationHandler,
} from "./jsonRpcDispatch";
import { JSONRPC_VERSION, type JsonRpcRequest } from "./jsonRpcEnvelope";

/**
 * JSON-RPC 2.0 client for `codex app-server` over stdio. It owns the
 * request ids and the send and subscribe surface, and joins the child
 * process (`AppServerProcess`) to the frame routing (`JsonRpcDispatch`).
 * It never retries and knows no method by name. No `vscode` import, so
 * a plain Node script can drive it.
 */

/** How long a request waits for its answer unless the call names its
 * own limit. Every request answers quickly: a turn's reply arrives as
 * notifications, not as the answer to `turn/start`. */
const REQUEST_TIMEOUT_MS = 30_000;

/** How long `shutdown` waits for the child to exit before killing it. */
const DEFAULT_SHUTDOWN_GRACE_MS = 2000;

interface AppServerClientOptions {
  logger: EpicHandshakeLogger;
  /** Prefixes this client's log lines. */
  instanceId: string;
  /** The Codex CLI to run, as the resolver found it. */
  cli: LaunchableCli;
}

export class AppServerClient {
  private nextRequestId = 1;
  private readonly dispatch: JsonRpcDispatch;
  private readonly process: AppServerProcess;

  constructor(options: AppServerClientOptions) {
    this.dispatch = new JsonRpcDispatch(options.logger, options.instanceId);
    this.process = new AppServerProcess(options.logger, options.instanceId, options.cli, {
      onLine: (line) => this.dispatch.routeFrame(line),
      onFailure: (err) => this.dispatch.failAllPending(err),
    });
  }

  /** Spawn the child. `initialize` has to be the first request. */
  spawn(): void {
    this.process.spawn();
  }

  get isAlive(): boolean {
    return this.process.isAlive;
  }

  /** Send a request and resolve with the server's raw `result`, which
   * the caller shape-checks. Rejects with the server's error message,
   * or with a transport failure (child dead, write error, timeout). */
  sendRequest(
    method: string,
    params: unknown,
    timeoutMs: number = REQUEST_TIMEOUT_MS
  ): Promise<unknown> {
    return new Promise((resolve, reject) => {
      if (!this.isAlive) {
        reject(new Error("AppServerClient: not alive"));
        return;
      }
      const id = this.nextRequestId++;
      const request: JsonRpcRequest = {
        jsonrpc: JSONRPC_VERSION,
        id,
        method,
        params,
      };

      const timer = setTimeout(() => {
        if (this.dispatch.hasPending(id)) {
          this.dispatch.failPending(
            id,
            new Error(
              `AppServerClient: request ${method} (id=${id}) timed out after ${timeoutMs}ms`
            )
          );
        }
      }, timeoutMs);
      timer.unref?.();

      this.dispatch.registerPending(id, { method, resolve, reject, timer });

      try {
        this.process.write(`${JSON.stringify(request)}\n`, (err) =>
          this.dispatch.failPending(id, err)
        );
      } catch (err) {
        this.dispatch.failPending(id, err as Error);
      }
    });
  }

  /** Send a notification: no id, and no answer comes back. */
  sendNotification(method: string, params: unknown): void {
    if (!this.isAlive) {
      throw new Error("AppServerClient: not alive");
    }
    this.process.write(
      `${JSON.stringify({ jsonrpc: JSONRPC_VERSION, method, params })}\n`
    );
  }

  /** Subscribe to a notification method. Handlers for one method fire
   * in the order they subscribed. */
  onNotification(
    method: string,
    handler: NotificationHandler
  ): ClientDisposable {
    return this.dispatch.addNotificationHandler(method, handler);
  }

  /** Ask the child to exit and wait up to `graceMs` before killing it.
   * Safe to call again, or after the child is gone. */
  shutdown(graceMs: number = DEFAULT_SHUTDOWN_GRACE_MS): Promise<void> {
    return this.process.shutdown(graceMs);
  }

  /** Kill the child and its process tree now. Pending requests reject
   * at once. */
  forceKill(): void {
    this.process.forceKill();
  }
}
