import type { ChildProcess } from "node:child_process";
import {
  killCliProcessTree,
  spawnCli,
  type LaunchableCli,
} from "../../shared/providers/cliProcess";
import type { EpicHandshakeLogger } from "../epicHandshakeLogger";

/**
 * The `codex app-server` child process behind `AppServerClient`:
 * spawn, stdin writes, stdout line splitting, graceful shutdown, and
 * force-kill. Knows nothing about JSON-RPC. Every way the process can
 * end reports through `onFailure` so the client can reject whatever
 * is still pending with the matching reason.
 */

/** Subcommand arguments. `app-server` is the headless JSON-RPC
 * surface over stdio, its documented default transport. */
const CODEX_APP_SERVER_ARGS = ["app-server"];

/** Codex app-server writes one JSON object per line. */
const LINE_TERMINATOR = "\n";

interface AppServerProcessHooks {
  /** One complete stdout line, never blank. */
  onLine(line: string): void;
  /** The process is gone or unusable. Fires for spawn errors, an
   * unexpected exit, and both shutdown paths. */
  onFailure(err: Error): void;
}

export class AppServerProcess {
  private child: ChildProcess | null = null;
  private stdoutBuffer = "";
  private isShuttingDown = false;
  private hasSpawned = false;

  constructor(
    private readonly logger: EpicHandshakeLogger,
    private readonly instanceId: string,
    private readonly cli: LaunchableCli,
    private readonly hooks: AppServerProcessHooks
  ) {}

  /** Spawn the child with stdio pipes wired up. Throws on a second
   * call, and when the CLI cannot be launched safely. */
  spawn(): void {
    if (this.hasSpawned) {
      throw new Error("AppServerClient: already spawned");
    }
    this.hasSpawned = true;
    this.logger.info(
      `[${this.instanceId}] spawning ${this.cli.command} ${CODEX_APP_SERVER_ARGS.join(" ")}`
    );

    const child = spawnCli(this.cli, CODEX_APP_SERVER_ARGS, {
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
    });

    this.child = child;

    child.stdout?.setEncoding("utf8");
    child.stdout?.on("data", (chunk: string) => this.onStdoutChunk(chunk));
    child.stdout?.on("error", (err) => {
      this.logger.error(`[${this.instanceId}] stdout error: ${err.message}`);
    });

    // Codex app-server's stderr is intentionally drained and ignored.
    // The server emits structured operational logs there that the
    // extension cannot act on, and buffering them has leaked memory
    // on chatty builds.
    child.stderr?.resume();

    child.on("error", (err) => {
      this.logger.error(`[${this.instanceId}] spawn error: ${err.message}`);
      this.hooks.onFailure(err);
    });

    child.on("exit", (code, signal) => {
      this.logger.info(
        `[${this.instanceId}] app-server exited code=${code ?? "null"} signal=${signal ?? "null"}`
      );
      this.child = null;
      if (!this.isShuttingDown) {
        this.hooks.onFailure(
          new Error(
            `codex app-server exited unexpectedly (code=${code ?? "null"}, signal=${signal ?? "null"})`
          )
        );
      }
    });
  }

  /** Is the child process alive and usable? */
  get isAlive(): boolean {
    return this.child !== null && this.child.exitCode === null && !this.isShuttingDown;
  }

  /** Write one frame to stdin. Throws when stdin is not writable, and
   * reports an asynchronous write error through `onError`. */
  write(frame: string, onError?: (err: Error) => void): void {
    const stdin = this.child?.stdin ?? null;
    if (stdin === null || stdin.writable !== true) {
      throw new Error("stdin is not writable");
    }
    stdin.write(frame, (err) => {
      if (err !== null && err !== undefined) onError?.(err);
    });
  }

  /** Clean shutdown. Closes stdin, which the app-server takes as its
   * cue to exit, waits briefly, then force-kills whatever is left.
   * Safe to call multiple times or after the child has already exited. */
  async shutdown(graceMs: number): Promise<void> {
    if (this.isShuttingDown) return;
    this.isShuttingDown = true;
    this.logger.info(`[${this.instanceId}] shutting down app-server`);

    const child = this.child;
    if (child === null || child.exitCode !== null) {
      this.child = null;
      this.hooks.onFailure(new Error("AppServerClient: shutting down"));
      return;
    }

    try {
      child.stdin?.end();
    } catch {
      // best-effort
    }

    const exited = await new Promise<boolean>((resolve) => {
      const timer = setTimeout(() => resolve(false), graceMs);
      timer.unref?.();
      child.once("exit", () => {
        clearTimeout(timer);
        resolve(true);
      });
      // SIGTERM backs the closed stdin where it exists. Windows has no
      // such signal: `kill` there is the forced kill kept for below.
      if (process.platform !== "win32") {
        try {
          child.kill("SIGTERM");
        } catch {
          // best-effort
        }
      }
    });

    if (!exited) {
      this.logger.warn(`[${this.instanceId}] shutdown grace expired, force-killing`);
      killCliProcessTree(child);
    }

    this.child = null;
    this.hooks.onFailure(new Error("AppServerClient: shut down"));
  }

  /** Kill the child and its process tree now, with no grace. Pending
   * requests reject at once. Idempotent. */
  forceKill(): void {
    if (this.isShuttingDown) return;
    this.isShuttingDown = true;
    this.logger.info(`[${this.instanceId}] force-killing app-server`);
    const child = this.child;
    this.child = null;
    if (child !== null && child.exitCode === null) killCliProcessTree(child);
    this.hooks.onFailure(new Error("AppServerClient: force-killed"));
  }

  private onStdoutChunk(chunk: string): void {
    this.stdoutBuffer += chunk;
    while (true) {
      const nlIndex = this.stdoutBuffer.indexOf(LINE_TERMINATOR);
      if (nlIndex === -1) break;
      const line = this.stdoutBuffer.substring(0, nlIndex);
      this.stdoutBuffer = this.stdoutBuffer.substring(nlIndex + 1);
      if (line.trim() === "") continue;
      this.hooks.onLine(line);
    }
  }
}
