import { errorText } from "../../engine/errorText";
import { numberIn, objectIn, parseJsonObject, textIn, type JsonObject } from "../../engine/json";
import type { EpicHandshakeLogger } from "../epicHandshakeLogger";

/** Gets an event's `params` as they came, and checks what it needs of them. */
type EventListener = (params: unknown) => void;

interface OpenRequest {
  method: string;
  resolve: (result: unknown) => void;
  reject: (error: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

/**
 * Hands on what the app-server writes: an answer to whoever asked, and an event to whoever listens. Codex
 * leaves out the `jsonrpc` field that the protocol asks for, so nothing here goes by it.
 */
export class FrameRouter {
  private readonly requests = new Map<number, OpenRequest>();
  private readonly listeners = new Map<string, Set<EventListener>>();

  constructor(
    private readonly logger: EpicHandshakeLogger,
    private readonly name: string
  ) {}

  expectAnswer(id: number, request: OpenRequest): void {
    this.requests.set(id, request);
  }

  listen(method: string, listener: EventListener): { dispose(): void } {
    const listeners = this.listeners.get(method) ?? new Set();
    this.listeners.set(method, listeners.add(listener));
    return { dispose: () => void listeners.delete(listener) };
  }

  /** One line of the app-server. What's in it never reaches the log, since it can be a prompt. */
  route(line: string): void {
    const frame = parseJsonObject(line);
    const id = numberIn(frame, "id");
    const method = textIn(frame, "method");
    if (frame !== null && id !== null && ("result" in frame || "error" in frame)) {
      this.answer(id, frame);
    } else if (frame !== null && method !== null && !("id" in frame)) {
      this.tell(method, frame.params);
    } else {
      const shape = frame === null ? `${line.length} characters` : `with ${Object.keys(frame).slice(0, 10).join(", ")}`;
      this.logger.warn(`[${this.name}] a line that's neither an answer nor an event: ${shape}`);
    }
  }

  /** Does nothing for a request that's settled. */
  fail(id: number, error: Error): void {
    this.take(id)?.reject(error);
  }

  failAll(error: Error): void {
    for (const id of [...this.requests.keys()]) this.fail(id, error);
  }

  private take(id: number): OpenRequest | undefined {
    const request = this.requests.get(id);
    this.requests.delete(id);
    clearTimeout(request?.timer);
    return request;
  }

  private answer(id: number, frame: JsonObject): void {
    const request = this.take(id);
    if (request === undefined) {
      this.logger.warn(`[${this.name}] an answer nobody waits for any more (request ${id})`);
      return;
    }
    if (frame.error === undefined || frame.error === null) return request.resolve(frame.result);
    const error = objectIn(frame, "error");
    // Callers go by the words, since Codex's codes change from version to version.
    const message = textIn(error, "message") ?? `Codex refused ${request.method}`;
    this.logger.warn(`[${this.name}] ${request.method} failed (${numberIn(error, "code")}): ${message}`);
    request.reject(new Error(message));
  }

  private tell(method: string, params: unknown): void {
    for (const listener of this.listeners.get(method) ?? []) {
      try {
        listener(params);
      } catch (error) {
        this.logger.error(`[${this.name}] what follows ${method} failed: ${errorText(error)}`);
      }
    }
  }
}
