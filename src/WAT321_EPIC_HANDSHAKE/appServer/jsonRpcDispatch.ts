import {
  isJsonRpcErrorResponse,
  isJsonRpcNotification,
  isJsonRpcResponse,
  type JsonRpcErrorResponse,
  type JsonRpcNotification,
  type JsonRpcResponse,
} from "./jsonRpcEnvelope";
import type { EpicHandshakeLogger } from "../epicHandshakeLogger";

/**
 * Routes what `codex app-server` writes back: an answer to its pending
 * request, a notification to its subscribers. It also rejects pending
 * requests when one times out or the transport fails. `AppServerClient`
 * owns the write side.
 */

/** Receives a notification's raw `params` and checks their shape. */
export type NotificationHandler = (params: unknown) => void;

/** What `onNotification` returns. The shape of VS Code's `Disposable`
 * without the `vscode` import. */
export interface ClientDisposable {
  dispose(): void;
}

/** What `sendRequest` rejects with when the server answers with a
 * JSON-RPC error. Callers read the message, since Codex's numeric
 * codes are not stable across its versions. */
class AppServerRequestError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AppServerRequestError";
  }
}

interface PendingRequest {
  method: string;
  resolve(result: unknown): void;
  reject(error: Error): void;
  timer: ReturnType<typeof setTimeout>;
}

/** The top-level keys of a frame, for the log. A frame's values can
 * hold prompt content and never reach the log. */
function frameShapeForLog(line: string): string {
  try {
    const parsed = JSON.parse(line);
    if (parsed !== null && typeof parsed === "object") {
      return `keys=[${Object.keys(parsed).slice(0, 10).join(",")}]`;
    }
    return `type=${typeof parsed}`;
  } catch {
    return `unparseable len=${line.length}`;
  }
}

export class JsonRpcDispatch {
  private readonly pending = new Map<number, PendingRequest>();
  private readonly notificationHandlers = new Map<
    string,
    Set<NotificationHandler>
  >();

  constructor(
    private readonly logger: EpicHandshakeLogger,
    private readonly instanceId: string
  ) {}

  registerPending(id: number, pending: PendingRequest): void {
    this.pending.set(id, pending);
  }

  hasPending(id: number): boolean {
    return this.pending.has(id);
  }

  /** Route one inbound frame to its pending request or to the
   * notification's subscribers. A malformed frame is logged and
   * dropped. */
  routeFrame(line: string): void {
    let parsed: unknown;
    try {
      parsed = JSON.parse(line);
    } catch (err) {
      this.logger.error(
        `[${this.instanceId}] malformed JSON frame: ${(err as Error).message}`
      );
      return;
    }

    if (isJsonRpcResponse(parsed)) {
      this.routeResponse(parsed);
      return;
    }
    if (isJsonRpcNotification(parsed)) {
      this.routeNotification(parsed);
      return;
    }
    const shape = frameShapeForLog(line);
    this.logger.warn(
      `[${this.instanceId}] unexpected frame shape (neither response nor notification): ${shape}`
    );
  }

  /** Subscribe to a notification method. Handlers for one method fire
   * in the order they subscribed. */
  addNotificationHandler(
    method: string,
    handler: NotificationHandler
  ): ClientDisposable {
    let handlers = this.notificationHandlers.get(method);
    if (handlers === undefined) {
      handlers = new Set();
      this.notificationHandlers.set(method, handlers);
    }
    handlers.add(handler);
    return {
      dispose: (): void => {
        const set = this.notificationHandlers.get(method);
        if (set !== undefined) {
          set.delete(handler);
          if (set.size === 0) this.notificationHandlers.delete(method);
        }
      },
    };
  }

  /** Reject one pending request. Does nothing once it has settled. */
  failPending(id: number, error: Error): void {
    const pending = this.pending.get(id);
    if (pending === undefined) return;
    this.pending.delete(id);
    clearTimeout(pending.timer);
    pending.reject(error);
  }

  /** Reject every pending request, for a child that died or shut down. */
  failAllPending(error: Error): void {
    if (this.pending.size === 0) return;
    const entries = Array.from(this.pending.entries());
    this.pending.clear();
    for (const [, pending] of entries) {
      clearTimeout(pending.timer);
      pending.reject(error);
    }
  }

  private routeResponse(response: JsonRpcResponse): void {
    const id = response.id;
    const pending = this.pending.get(id);
    if (pending === undefined) {
      this.logger.warn(
        `[${this.instanceId}] response for unknown request id=${id}`
      );
      return;
    }
    this.pending.delete(id);
    clearTimeout(pending.timer);

    if (isJsonRpcErrorResponse(response)) {
      pending.reject(this.toRequestError(pending.method, response));
      return;
    }
    pending.resolve(response.result);
  }

  private routeNotification(notification: JsonRpcNotification): void {
    const handlers = this.notificationHandlers.get(notification.method);
    if (handlers === undefined || handlers.size === 0) return;
    for (const handler of handlers) {
      try {
        handler(notification.params);
      } catch (err) {
        this.logger.error(
          `[${this.instanceId}] notification handler for ${notification.method} threw: ${(err as Error).message}`
        );
      }
    }
  }

  private toRequestError(
    method: string,
    response: JsonRpcErrorResponse
  ): AppServerRequestError {
    const { code, message } = response.error;
    this.logger.warn(
      `[${this.instanceId}] request ${method} failed code=${code} message=${message}`
    );
    return new AppServerRequestError(message);
  }
}
