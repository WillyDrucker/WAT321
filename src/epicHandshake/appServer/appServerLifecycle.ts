import { errorText } from "../../engine/errorText";
import type { ResolvedCli } from "../../shared/providers/cliResolver";
import {
  codexCliIdentity,
  forgetResolvedCodexCli,
  peekResolvedCodexCli,
  resolveCodexCli,
} from "../../shared/providers/codex/cliResolver";
import { clearCodexCatalog } from "../../shared/providers/codex/modelCatalog";
import { askModelList } from "../codexSettings/codexModelList";
import type { EpicHandshakeLogger } from "../epicHandshakeLogger";
import { spawnInitializedAppServer } from "./appServerBootstrap";
import type { AppServerClient } from "./appServerClient";

const IDLE_TIMEOUT_MS = 15 * 60_000;
/** How soon to look again when a turn is running by then. */
const IDLE_RECHECK_MS = 60_000;

const CODEX_UNAVAILABLE =
  "The Codex CLI is unavailable. Install the codex CLI or the ChatGPT extension for VS Code, then try again.";
const BRIDGE_INTERRUPTED =
  "The Codex bridge was stopped or restarted while Codex was starting. Send the prompt again.";

/**
 * Keeps one app-server warm for the bridge's turns: it starts with the first turn, ends after a while without
 * one, and makes way for a new one once Codex is upgraded.
 */
export class AppServerLifecycle {
  private client: AppServerClient | null = null;
  /** Whoever asks while one starts waits for the same one. */
  private starting: Promise<AppServerClient> | null = null;
  /** Changes with each stop and restart. An app-server that was started before is ended when it's ready. */
  private generation = 0;
  private isStopped = false;
  private idleTimer: ReturnType<typeof setTimeout> | undefined;

  constructor(
    private readonly logger: EpicHandshakeLogger,
    /** True during a turn, which must not lose its app-server. */
    private readonly isProcessing: () => boolean
  ) {}

  /** The warm one, or a new one. A turn asks once, before its first request, so an old one can go here. */
  async ensureClient(): Promise<AppServerClient> {
    if (this.isStopped) throw new Error(BRIDGE_INTERRUPTED);
    if (this.client !== null && this.canStay(this.client)) return this.client;
    this.client = null;
    this.starting ??= this.start(this.generation);
    return this.starting;
  }

  private canStay(client: AppServerClient): boolean {
    if (!client.isAlive) {
      this.logger.info("codex app-server isn't running any more, so a new one starts");
      return false;
    }
    // Nothing found, or not looked yet, says nothing against the one that runs.
    const installed = peekResolvedCodexCli();
    if (!installed || codexCliIdentity(installed) === codexCliIdentity(client.cli)) return true;
    this.logger.info(`Codex changed from ${codexCliIdentity(client.cli)} to ${codexCliIdentity(installed)}`);
    void client.shutdown();
    // The new Codex can have other models.
    clearCodexCatalog();
    return false;
  }

  private async start(generation: number): Promise<AppServerClient> {
    try {
      const client = await spawnInitializedAppServer(this.logger, "codexDispatcher", await this.findCli());
      if (generation !== this.generation) {
        client.forceKill();
        throw new Error(BRIDGE_INTERRUPTED);
      }
      this.client = client;
      // Nobody waits for it. A turn that needs the list joins this request.
      void askModelList(client, this.logger);
      return client;
    } finally {
      // After a stop or a restart it can be the next one's already.
      if (generation === this.generation) this.starting = null;
    }
  }

  /** Looks again when none was found before, since Codex may have been installed or upgraded meanwhile. */
  private async findCli(): Promise<ResolvedCli> {
    const known = await resolveCodexCli();
    if (known !== null) return known;
    forgetResolvedCodexCli();
    const found = await resolveCodexCli();
    if (found === null) throw new Error(CODEX_UNAVAILABLE);
    return found;
  }

  /** Starts it ahead of the next turn, after a restart of the bridge. A failure is left for that turn. */
  async prewarm(): Promise<void> {
    if (this.client?.isAlive) return;
    try {
      await this.ensureClient();
      this.resetIdleTimer();
    } catch (error) {
      this.logger.info(`codex app-server didn't start ahead of the next turn: ${errorText(error)}`);
    }
  }

  /** Ends it, so the next turn gets a new one. What's known of Codex goes too, since a restart is what the user
   * tries when Codex changed. */
  forceRestart(): void {
    clearCodexCatalog();
    forgetResolvedCodexCli();
    this.dropStarting();
    this.client?.forceKill();
    this.client = null;
  }

  /** For the start and the end of each turn. */
  resetIdleTimer(): void {
    if (this.isStopped) return;
    this.closeAfter(IDLE_TIMEOUT_MS);
  }

  /** For good. */
  async stop(): Promise<void> {
    this.isStopped = true;
    this.dropStarting();
    clearTimeout(this.idleTimer);
    await this.client?.shutdown();
    this.client = null;
    clearCodexCatalog();
  }

  private dropStarting(): void {
    this.generation++;
    this.starting = null;
  }

  private closeAfter(ms: number): void {
    clearTimeout(this.idleTimer);
    this.idleTimer = setTimeout(() => {
      if (this.isProcessing()) return this.closeAfter(IDLE_RECHECK_MS);
      this.logger.info("codex app-server was idle for a while and is closed");
      // Its models stay known, since the same Codex starts the next time.
      void this.client?.shutdown();
      this.client = null;
    }, ms);
  }
}
