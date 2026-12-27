import type { ChildProcess } from "node:child_process";
import { killCliProcessTree, spawnCli, type LaunchableCli } from "../../shared/providers/cliProcess";
import type { EpicHandshakeLogger } from "../epicHandshakeLogger";

const ARGS = ["app-server"];

interface AppServerProcessHooks {
  /** A whole line of its output, never an empty one. */
  onLine: (line: string) => void;
  /** It's gone or can't be used, however that came about. */
  onEnd: (error: Error) => void;
}

/** The running `codex app-server`: starts it, writes to it, cuts its output into lines and ends it. */
export class AppServerProcess {
  private child: ChildProcess | null = null;
  private unfinishedLine = "";
  private isEnding = false;

  constructor(
    private readonly logger: EpicHandshakeLogger,
    private readonly name: string,
    private readonly cli: LaunchableCli,
    private readonly hooks: AppServerProcessHooks
  ) {}

  /** It throws when the command line can't be handed to the shell safely. */
  spawn(): void {
    this.logger.info(`[${this.name}] starting ${this.cli.command} ${ARGS.join(" ")}`);
    const child = spawnCli(this.cli, ARGS, { stdio: ["pipe", "pipe", "pipe"], windowsHide: true });
    this.child = child;

    child.stdout?.setEncoding("utf8");
    child.stdout?.on("data", (piece: string) => this.onOutput(piece));
    child.stdout?.on("error", (error) => this.logger.error(`[${this.name}] its output failed: ${error.message}`));
    // Each write hears of its own failure. With nobody listening here it would count as an uncaught one.
    child.stdin?.on("error", () => undefined);
    // Codex's own log. It has to be read, or a full pipe would stop Codex.
    child.stderr?.resume();
    child.on("error", (error) => {
      this.logger.error(`[${this.name}] it didn't start: ${error.message}`);
      this.hooks.onEnd(error);
    });
    child.on("exit", (code, signal) => {
      const how = signal === null ? `code ${code}` : `signal ${signal}`;
      this.logger.info(`[${this.name}] app-server ended with ${how}`);
      this.child = null;
      if (!this.isEnding) this.hooks.onEnd(new Error(`Codex ended unexpectedly, with ${how}.`));
    });
  }

  get isAlive(): boolean {
    return this.child !== null && this.child.exitCode === null && !this.isEnding;
  }

  write(line: string, onError: (error: Error) => void): void {
    const input = this.child?.stdin;
    if (!input?.writable) return onError(new Error("Codex isn't running."));
    input.write(line, (error) => {
      if (error) onError(error);
    });
  }

  /** Lets it end by itself, and ends it after `graceMs`. */
  async shutdown(graceMs: number): Promise<void> {
    if (this.isEnding) return;
    this.isEnding = true;
    const { child } = this;
    this.child = null;
    if (child !== null && child.exitCode === null) {
      this.logger.info(`[${this.name}] closing app-server`);
      if (!(await this.endsByItself(child, graceMs))) killCliProcessTree(child);
    }
    this.hooks.onEnd(new Error("Codex was closed."));
  }

  /** Ends it and all it started, at once. */
  forceKill(): void {
    if (this.isEnding) return;
    this.isEnding = true;
    const { child } = this;
    this.child = null;
    if (child !== null && child.exitCode === null) {
      this.logger.info(`[${this.name}] ending app-server`);
      killCliProcessTree(child);
    }
    this.hooks.onEnd(new Error("Codex was stopped."));
  }

  private endsByItself(child: ChildProcess, graceMs: number): Promise<boolean> {
    return new Promise((resolve) => {
      const timer = setTimeout(() => resolve(false), graceMs);
      timer.unref();
      child.once("exit", () => {
        clearTimeout(timer);
        resolve(true);
      });
      // That's its cue. On Windows a signal would end it at once.
      child.stdin?.end();
      if (process.platform !== "win32") child.kill("SIGTERM");
    });
  }

  private onOutput(piece: string): void {
    const lines = (this.unfinishedLine + piece).split("\n");
    this.unfinishedLine = lines.pop() ?? "";
    for (const line of lines) {
      if (line.trim() !== "") this.hooks.onLine(line);
    }
  }
}
