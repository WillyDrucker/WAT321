import type { ResolvedCli } from "../../shared/providers/cliResolver";
import type { EpicHandshakeLogger } from "../epicHandshakeLogger";
import { AppServerProcess } from "./appServerProcess";
import { FrameRouter } from "./frameRouter";

/** Even a turn is answered at once, since its reply comes as events later on. */
const ANSWER_TIMEOUT_MS = 30_000;
const SHUTDOWN_GRACE_MS = 2_000;

/** Asks one `codex app-server`, in JSON-RPC over its input and output. */
export class AppServerClient {
  private lastId = 0;
  private readonly router: FrameRouter;
  private readonly process: AppServerProcess;

  /** `name` stands before its lines in the log. */
  constructor(
    logger: EpicHandshakeLogger,
    name: string,
    /** The Codex that runs. It stays this one when the user upgrades meanwhile. */
    readonly cli: ResolvedCli
  ) {
    this.router = new FrameRouter(logger, name);
    this.process = new AppServerProcess(logger, name, cli, {
      onLine: (line) => this.router.route(line),
      onEnd: (error) => this.router.failAll(error),
    });
  }

  /** `initialize` has to be the first request after it. */
  spawn(): void {
    this.process.spawn();
  }

  get isAlive(): boolean {
    return this.process.isAlive;
  }

  /** Resolves to the answer as it came, which the caller checks. It's never asked a second time. */
  sendRequest(method: string, params: unknown, timeoutMs = ANSWER_TIMEOUT_MS): Promise<unknown> {
    return new Promise((resolve, reject) => {
      const id = ++this.lastId;
      const fail = (error: Error): void => this.router.fail(id, error);
      const timer = setTimeout(
        () => fail(new Error(`Codex didn't answer ${method} within ${timeoutMs / 1_000} seconds.`)),
        timeoutMs
      );
      timer.unref();
      this.router.expectAnswer(id, { method, resolve, reject, timer });
      this.write({ id, method, params }, fail);
    });
  }

  /** For what gets no answer. When it can't be sent, the next request says so. */
  sendNotification(method: string, params: unknown): void {
    this.write({ method, params }, () => undefined);
  }

  onNotification(method: string, listener: (params: unknown) => void): { dispose(): void } {
    return this.router.listen(method, listener);
  }

  shutdown(graceMs = SHUTDOWN_GRACE_MS): Promise<void> {
    return this.process.shutdown(graceMs);
  }

  forceKill(): void {
    this.process.forceKill();
  }

  private write(frame: object, onError: (error: Error) => void): void {
    this.process.write(`${JSON.stringify({ jsonrpc: "2.0", ...frame })}\n`, onError);
  }
}
