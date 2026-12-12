import { existsSync, mkdirSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { pruneSentArchives } from "../../engine/inbox/sentArchive";
import { workspaceHash } from "../../engine/workspaceHash";
import { refreshClaim, releaseClaim, tryAcquireClaim } from "../../shared/claimFile";
import { PathWatcher } from "../../shared/polling/pathWatcher";
import { AppServerLifecycle } from "../appServer/appServerLifecycle";
import { hydrateCodexCatalog } from "../codexSettings/codexCatalogRefresh";
import {
  compactBridgeThread,
  describeCompactOutcome,
  type CompactOutcome,
} from "../codexThread/threadCompaction";
import { dispatchTurn } from "./codexTurnDispatch";
import {
  inboxClaudeDir,
  inboxCodexDir,
  sentClaudeDir,
  sentCodexDir,
} from "../epicHandshakePaths";
import type { EpicHandshakeLogger } from "../epicHandshakeLogger";
import {
  COMPACT_INTENT,
  newEnvelopeId,
  readEnvelope,
  writeEnvelopeAtomic,
  type Envelope,
} from "./envelope";
import { moveToSent, purgeSent } from "./mailbox";
import { writeSuppressCodexToast } from "./turnFlags";

/**
 * Watches `inbox/codex/<wshash>/` for envelopes from Claude, dispatches
 * each to `codex app-server` on the shared per-workspace thread, and
 * writes the reply back to `inbox/claude/<wshash>/` so the channel MCP
 * server can push it into the originating Claude session.
 *
 * This file owns the orchestration shell: inbox watching, per-envelope
 * claim arbitration, and reply envelope writing. The app-server child
 * and its idle shutdown live in `appServerLifecycle.ts`, the per-turn
 * thread / dispatch / recover flow in `codexTurnDispatch.ts`, and the
 * turn run loop in `turnRunner.ts`.
 */

/** Cadence of `runPurge`: the mailbox sweeps in `mailbox.ts` and the
 * sent-archive cap, so the mail folders stay bounded. */
const PURGE_INTERVAL_MS = 5 * 60 * 1000;
/** Per-envelope claim TTL. Two VS Code windows on the same workspace
 * each watch the same `inbox/codex/<wsHash>/` directory - without a
 * claim, both would dispatch the same envelope and write duplicate
 * replies. A crashed dispatcher's claim ages out and the surviving
 * window picks up the orphan on its next scan. */
const ENVELOPE_CLAIM_TTL_MS = 30 * 60 * 1000;
/** A turn with no hard cap (fire-and-forget, persistent effort) can
 * outlast the TTL, so the holder restamps its claim while it works. */
const ENVELOPE_CLAIM_REFRESH_MS = 5 * 60 * 1000;

export class CodexDispatcher {
  private watcher: PathWatcher | null = null;
  private purgeTimer: ReturnType<typeof setInterval> | null = null;
  private disposed = false;
  private processing = false;
  private readonly appServer: AppServerLifecycle;
  /** Workspace identity for inbox/sent partitioning. Multiple
   * dispatchers across separate VS Code instances each watch their
   * own `<wshash>` subfolder, so envelopes meant for one workspace
   * can never be picked up by another's dispatcher. */
  private readonly wsHash: string;
  private readonly inboxCodex: string;
  private readonly inboxClaude: string;
  private readonly sentCodex: string;
  private readonly sentClaude: string;

  constructor(
    private readonly workspacePath: string,
    private readonly logger: EpicHandshakeLogger
  ) {
    this.wsHash = workspaceHash(workspacePath);
    this.inboxCodex = inboxCodexDir(this.wsHash);
    this.inboxClaude = inboxClaudeDir(this.wsHash);
    this.sentCodex = sentCodexDir(this.wsHash);
    this.sentClaude = sentClaudeDir(this.wsHash);
    this.appServer = new AppServerLifecycle(logger, () => this.processing);
  }

  start(): void {
    for (const dir of [
      this.inboxCodex,
      this.inboxClaude,
      this.sentCodex,
      this.sentClaude,
    ]) {
      if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
    }
    this.logger.info(
      `codex dispatcher binding to workspace ${this.wsHash} path=${this.workspacePath}`
    );
    this.watcher = new PathWatcher(
      () => {
        void this.drainInbox();
      },
      { debounceMs: 250 }
    );
    this.watcher.sync(this.inboxCodex);
    void this.drainInbox();
    this.runPurge();
    this.purgeTimer = setInterval(() => this.runPurge(), PURGE_INTERVAL_MS);
    this.purgeTimer.unref?.();
    // Load the model catalog this binary wrote on a previous run. It
    // reads one small file and spawns nothing, so the tier's rule
    // against activate-time daemons holds. Without it a fresh window's
    // model picker reads the shared, often clobbered models cache.
    void hydrateCodexCatalog(this.logger);
    this.logger.info("codex dispatcher started");
  }

  /** Spawn the app-server ahead of the first dispatch. Only bridge
   * restart calls this, see `AppServerLifecycle.prewarm`. */
  prewarm(): Promise<void> {
    return this.appServer.prewarm();
  }

  /** Kill the app-server now so the next dispatch spawns fresh. */
  forceRestart(): void {
    this.appServer.forceRestart();
  }

  /** Compact the active session for the menu, under the lock a turn
   * holds. An envelope that arrived meanwhile drains once it is free. */
  async compactSession(): Promise<CompactOutcome> {
    if (this.disposed || this.processing) return { kind: "busy" };
    this.processing = true;
    try {
      return await this.runCompaction();
    } finally {
      this.processing = false;
      void this.drainInbox();
    }
  }

  /** Caller holds the processing lock. */
  private async runCompaction(): Promise<CompactOutcome> {
    this.appServer.resetIdleTimer();
    const outcome = await compactBridgeThread({
      workspacePath: this.workspacePath,
      logger: this.logger,
      ensureClient: () => this.appServer.ensureClient(),
    });
    this.appServer.resetIdleTimer();
    return outcome;
  }

  async stop(): Promise<void> {
    this.disposed = true;
    if (this.watcher) {
      this.watcher.close();
      this.watcher = null;
    }
    if (this.purgeTimer) {
      clearInterval(this.purgeTimer);
      this.purgeTimer = null;
    }
    await this.appServer.stop();
  }

  private runPurge(): void {
    purgeSent({
      sentCodex: this.sentCodex,
      inboxClaude: this.inboxClaude,
      sentClaude: this.sentClaude,
      logger: this.logger,
    });
    pruneSentArchives(this.workspacePath);
  }

  private async drainInbox(): Promise<void> {
    if (this.disposed || this.processing) return;
    this.processing = true;
    try {
      let files: string[];
      try {
        files = readdirSync(this.inboxCodex).filter((f) => f.endsWith(".md"));
      } catch {
        return;
      }
      files.sort();
      for (const f of files) {
        if (this.disposed) return;
        const envelopePath = join(this.inboxCodex, f);
        const claimPath = `${envelopePath}.claim`;
        // Cross-window arbitration: same-workspace siblings race on
        // the same inbox dir. Claim before reading - loser skips. TTL
        // reclaims stale claims so a crashed dispatcher cannot
        // deadlock the envelope forever.
        if (!tryAcquireClaim(claimPath, ENVELOPE_CLAIM_TTL_MS)) continue;
        const keepClaim = setInterval(() => refreshClaim(claimPath), ENVELOPE_CLAIM_REFRESH_MS);
        keepClaim.unref?.();
        try {
          await this.processEnvelope(envelopePath);
        } finally {
          clearInterval(keepClaim);
          releaseClaim(claimPath);
        }
      }
    } finally {
      this.processing = false;
    }
  }

  private async processEnvelope(path: string): Promise<void> {
    const env = readEnvelope(path);
    if (!env) {
      this.logger.warn(`failed to parse envelope ${path}, moving to sent`);
      moveToSent(path, this.sentCodex);
      return;
    }
    if (env.target !== "codex") {
      this.logger.warn(`envelope ${env.id} target=${env.target}, quarantining`);
      moveToSent(path, this.sentCodex);
      return;
    }

    // A compact request rides the prompt inbox, so it queues behind a turn.
    if (env.intent === COMPACT_INTENT) {
      const outcome = await this.runCompaction();
      this.writeReply(env, {
        body: describeCompactOutcome(outcome),
        intent: outcome.kind === "compacted" ? "assessment" : "blocker",
      });
      moveToSent(path, this.sentCodex);
      return;
    }

    // Start the idle window at turn start so a turn arriving 14:59 into
    // the previous window is not cut off by the idle shutdown
    // SIGKILL'ing the child mid-stream (#81).
    this.appServer.resetIdleTimer();

    try {
      const reply = await dispatchTurn(
        {
          workspacePath: this.workspacePath,
          wsHash: this.wsHash,
          logger: this.logger,
          ensureClient: () => this.appServer.ensureClient(),
          forceRestart: () => this.appServer.forceRestart(),
        },
        env
      );
      this.writeReply(env, { body: reply, intent: "assessment" });
      // Belt-and-suspenders sentinel write. dispatchTurn also writes
      // this on its success and recovery paths - the read side is
      // consume-on-read so a double-write is harmless.
      writeSuppressCodexToast(this.workspacePath);
      moveToSent(path, this.sentCodex);
      this.appServer.resetIdleTimer();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.logger.error(`dispatch failed for ${env.id}: ${msg}`);
      // Many failures arrive AFTER Codex's work landed on disk, the
      // reply-marshal step being what broke (#73 / #75 / #69). So the
      // body sends the caller to check the disk and the inbox first,
      // and gates a re-issue on nothing having landed.
      this.writeReply(env, {
        body:
          `Codex bridge turn ended without a reply payload (chain ${env.chainId}). ` +
          "Codex's underlying work may still have landed on disk - check the workspace for new files / commits / artifacts, and check `wat321_bridge()` for a late reply, before treating this as a failure. " +
          "Re-issue only if nothing landed, since re-issuing while the turn may still be running starts a parallel turn. To recover bridge state, pick Restart Epic Handshake Bridge from the status bar. " +
          "Open the WAT321: Epic Handshake output channel for the lower-layer error detail.",
        intent: "blocker",
      });
      moveToSent(path, this.sentCodex);
    }
  }

  private writeReply(
    original: Envelope,
    opts: { body: string; intent: string }
  ): void {
    const reply: Envelope = {
      id: newEnvelopeId(),
      chainId: original.chainId,
      iteration: original.iteration + 1,
      source: "codex",
      target: "claude",
      sourceSessionFp: original.sourceSessionFp,
      priority: original.priority,
      intent: opts.intent,
      workspacePath: original.workspacePath,
      createdAt: new Date().toISOString(),
      replyTo: original.id,
      body: opts.body,
    };
    const out = join(this.inboxClaude, `${reply.id}.md`);
    writeEnvelopeAtomic(out, reply);
    this.logger.info(
      `reply written ${reply.id} chain=${reply.chainId} iter=${reply.iteration}`
    );
  }
}
