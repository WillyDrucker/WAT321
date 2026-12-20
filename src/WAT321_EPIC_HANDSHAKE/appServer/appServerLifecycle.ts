import {
  codexCliIdentity,
  forgetResolvedCodexCli,
  peekResolvedCodexCli,
  resolveCodexCli,
} from "../../shared/providers/codex/cliResolver";
import type { ResolvedCli } from "../../shared/providers/cliResolver";
import { clearCodexCatalog } from "../../shared/providers/codex/modelCatalog";
import { spawnInitializedAppServer } from "./appServerBootstrap";
import type { AppServerClient } from "./appServerClient";
import { syncCodexCatalog } from "../codexSettings/codexCatalogSync";
import type { EpicHandshakeLogger } from "../epicHandshakeLogger";

/**
 * The dispatcher's warm `codex app-server` child: spawned on first use,
 * shut down after an idle window that never ends mid-turn, and killed
 * on a bridge restart. It follows the Codex resolver, so when Codex is
 * upgraded under an open window the next turn retires the warm child
 * and spawns on the new binary, and the model picker never offers a
 * model the dispatching binary cannot run.
 */

const IDLE_TIMEOUT_MS = 15 * 60 * 1000;
/** Re-check cadence when the idle timer fires during a turn. */
const IDLE_RECHECK_MS = 60_000;

/** The turn's error when no Codex runs on this machine. */
const CODEX_UNAVAILABLE =
  "The Codex CLI is unavailable. Install the codex CLI or the ChatGPT extension for VS Code, then try again.";
/** The turn's error when the bridge is stopped or restarted under a
 * child that was still starting for it. */
const BRIDGE_INTERRUPTED =
  "The Codex bridge was stopped or restarted while Codex was starting. Send the prompt again.";

export class AppServerLifecycle {
  private client: AppServerClient | null = null;
  /** `codexCliIdentity` of the resolution the warm client spawned on. */
  private clientBinary: string | null = null;
  /** The spawn in progress. Every caller that asks during it joins it,
   * so two callers never start a child each. */
  private spawning: Promise<AppServerClient> | null = null;
  /** Moved by a stop and by a restart. A spawn that finishes under an
   * older value is reaped instead of becoming the warm client. */
  private generation = 0;
  private stopped = false;
  private idleTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(
    private readonly logger: EpicHandshakeLogger,
    /** True while an envelope is being processed, so the idle timer
     * defers instead of killing the child mid-turn. */
    private readonly isProcessing: () => boolean
  ) {}

  /** The warm client, spawned and initialized when absent. Called once
   * at the start of a turn, before any request rides the client, which
   * is what makes retiring a stale child here safe. */
  async ensureClient(): Promise<AppServerClient> {
    if (this.stopped) throw new Error(BRIDGE_INTERRUPTED);
    if (this.client !== null && !this.client.isAlive) {
      // Crashed, or killed from outside. Kept, it would fail every
      // prompt until the idle window ran out, and each prompt restarts
      // that window.
      this.logger.info("codex app-server is no longer running, spawning a fresh one");
      this.client = null;
    }
    if (this.client) {
      const current = peekResolvedCodexCli();
      // Undefined means a re-probe is in flight and null means no binary
      // answered it. Either way the warm child still runs, so keep it.
      if (current === undefined || current === null) return this.client;
      if (codexCliIdentity(current) === this.clientBinary) return this.client;
      this.logger.info(
        `codex binary changed (${this.clientBinary} -> ${codexCliIdentity(current)}), respawning app-server`
      );
      void this.client.shutdown();
      this.client = null;
      // The old binary's list, and any answer of it still on its way,
      // must not stand in for the new one.
      clearCodexCatalog();
    }
    this.spawning ??= this.spawnClient(this.generation);
    return this.spawning;
  }

  /** Spawn and initialize a child, and make it the warm client unless
   * the bridge was stopped or restarted meanwhile. */
  private async spawnClient(generation: number): Promise<AppServerClient> {
    try {
      const resolved = await this.resolveForSpawn();
      const client = await spawnInitializedAppServer(this.logger, "codexDispatcher", resolved);
      if (generation !== this.generation) {
        client.forceKill();
        throw new Error(BRIDGE_INTERRUPTED);
      }
      this.client = client;
      this.clientBinary = codexCliIdentity(resolved);
      // Not awaited: a turn on a pinned model does not need the catalog,
      // so the sync must not sit in front of it. A caller that does need
      // it joins the same sync through `freshenCodexCatalog`.
      void syncCodexCatalog(client, resolved, this.logger);
      return client;
    } finally {
      // A stop or a restart has already dropped this spawn, and may
      // have a newer one pending.
      if (generation === this.generation) this.spawning = null;
    }
  }

  /** The Codex CLI to spawn on. A cached "none" is asked again first:
   * it may predate an install or have landed mid-upgrade, and a window
   * should not need a reload to recover. */
  private async resolveForSpawn(): Promise<ResolvedCli> {
    let resolved = await resolveCodexCli();
    if (resolved === null) {
      forgetResolvedCodexCli();
      resolved = await resolveCodexCli();
    }
    if (resolved === null) throw new Error(CODEX_UNAVAILABLE);
    return resolved;
  }

  /** Spawn and initialize the child ahead of any turn. Idempotent, and
   * only a bridge restart asks for it: activation spawns nothing, so
   * the first dispatch otherwise pays the cold start itself. A failure
   * is logged and left for that dispatch to report. */
  async prewarm(): Promise<void> {
    if (this.client?.isAlive) return;
    try {
      await this.ensureClient();
      this.logger.info("codex app-server prewarmed and ready");
      this.resetIdleTimer();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.logger.info(`prewarm skipped: ${msg}`);
    }
  }

  /** Kill the child now, so the next dispatch spawns fresh. Idempotent. */
  forceRestart(): void {
    // Cleared even when no child runs. The user restarts the bridge
    // when Codex changed underneath it, and a catalog or a resolved
    // binary that outlived the process would describe the old one.
    clearCodexCatalog();
    forgetResolvedCodexCli();
    this.dropPendingSpawn();
    if (this.client === null) return;
    this.client.forceKill();
    this.client = null;
    this.logger.info("codex app-server force-killed (bridge restart)");
  }

  /** Start the idle window over. Called when a turn starts, so the
   * window never counts from the turn before, and when one ends. */
  resetIdleTimer(): void {
    if (this.stopped) return;
    if (this.idleTimer) clearTimeout(this.idleTimer);
    this.idleTimer = setTimeout(() => this.onIdleTimerFire(), IDLE_TIMEOUT_MS);
  }

  /** Final: a stopped lifecycle spawns nothing again. */
  async stop(): Promise<void> {
    this.stopped = true;
    this.dropPendingSpawn();
    if (this.idleTimer) {
      clearTimeout(this.idleTimer);
      this.idleTimer = null;
    }
    if (this.client) {
      try {
        await this.client.shutdown();
      } catch {
        // best-effort
      }
      this.client = null;
    }
    // A catalog left behind would answer for a process that is gone.
    clearCodexCatalog();
  }

  /** Disown a child that is still starting. It is killed when it
   * answers, and whoever waited on it is told why. */
  private dropPendingSpawn(): void {
    this.generation++;
    this.spawning = null;
  }

  /** The child is never idle-killed during a turn. When the timer
   * fires mid-turn, only this check is re-scheduled, not a whole new
   * idle window. history: #81. */
  private onIdleTimerFire(): void {
    if (this.isProcessing()) {
      this.logger.warn(
        "codex dispatcher idle timeout fired while processing, deferring shutdown"
      );
      this.idleTimer = setTimeout(() => this.onIdleTimerFire(), IDLE_RECHECK_MS);
      return;
    }
    this.logger.info("codex dispatcher idle timeout - closing app-server");
    if (this.client) {
      void this.client.shutdown();
      this.client = null;
    }
    // The catalog survives an idle shutdown: the same binary respawns,
    // so its answer still holds for the picker.
  }
}
