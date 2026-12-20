import { existsSync, mkdirSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { refreshClaim, releaseClaim, tryAcquireClaim } from "../../engine/fs/claimFile";
import { pruneSentArchives } from "../../engine/inbox/sentArchive";
import { workspaceHash } from "../../engine/workspaceHash";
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
  abandonedPromptReply,
  CANCELLED_REPLY,
  failedTurnReply,
} from "./dispatcherReplies";
import {
  inboxClaudeDir,
  inboxCodexDir,
  sentClaudeDir,
  sentCodexDir,
} from "../epicHandshakePaths";
import type { EpicHandshakeLogger } from "../epicHandshakeLogger";
import {
  COMPACT_INTENT,
  readEnvelope,
  replyEnvelopeFor,
  type Envelope,
} from "./envelope";
import { classifyFailure } from "./failureClassifier";
import { deliverReply, moveToSent, sweepMailbox } from "./mailbox";

/**
 * Watches this workspace's Codex inbox, runs each envelope as a turn on
 * the shared bridge thread, and writes the reply into the Claude inbox
 * for the MCP server to deliver. One envelope runs at a time, and a
 * claim file keeps a second window on the same workspace from running
 * the same one.
 */

const MAIL_SWEEP_INTERVAL_MS = 5 * 60 * 1000;
/** The poll behind the inbox watcher. It re-attaches a watcher that
 * failed or lost its folder, and finds a prompt whose event never came
 * or whose window exited. */
const RECOVERY_POLL_MS = 5_000;
/** How long an envelope claim holds without a refresh. A window that
 * exited loses its claim at once, so this covers only a holder whose
 * process cannot be checked. */
const ENVELOPE_CLAIM_TTL_MS = 30 * 60 * 1000;
/** An untimed turn can outlast the TTL, so the holder restamps its
 * claim while it works. */
const ENVELOPE_CLAIM_REFRESH_MS = 5 * 60 * 1000;

/** A prompt written this long before the dispatcher started was left
 * by an earlier session. Running it now would surprise whoever sent it,
 * so it is answered as abandoned. A prompt that arrives later runs
 * however long it queues. */
const ABANDONED_PROMPT_AGE_MS = 5 * 60 * 1000;

export class CodexDispatcher {
  private watcher: PathWatcher | null = null;
  private timers: ReturnType<typeof setInterval>[] = [];
  private disposed = false;
  private processing = false;
  private readonly startedAt = Date.now();
  private readonly appServer: AppServerLifecycle;
  /** The workspace's mailbox partition. Each window watches only its
   * own, so an envelope never reaches another workspace's dispatcher. */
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
    for (const dir of [this.inboxCodex, this.inboxClaude, this.sentCodex, this.sentClaude]) {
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
    this.sweepMail();
    this.every(MAIL_SWEEP_INTERVAL_MS, () => this.sweepMail());
    this.every(RECOVERY_POLL_MS, () => {
      this.watcher?.sync(this.inboxCodex);
      void this.drainInbox();
    });
    // Loads the model catalog this binary saved on an earlier run. One
    // small file read and no spawn, so nothing starts at activation.
    // Without it a fresh window's model picker reads the shared models
    // cache, which other Codex versions overwrite.
    void hydrateCodexCatalog(this.logger);
    this.logger.info("codex dispatcher started");
  }

  /** Spawn the app-server ahead of the first dispatch. Only a bridge
   * restart asks for this. */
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
    for (const timer of this.timers) clearInterval(timer);
    this.timers = [];
    await this.appServer.stop();
  }

  private every(intervalMs: number, run: () => void): void {
    const timer = setInterval(run, intervalMs);
    timer.unref?.();
    this.timers.push(timer);
  }

  /** Keeps the mail folders bounded: the age sweeps, then the cap on
   * the reply archives. */
  private sweepMail(): void {
    sweepMailbox({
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
        // Windows on the same workspace share this inbox. The claim
        // comes before the read, and the loser skips the envelope.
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

    const writtenAt = mtimeOf(path);
    if (this.startedAt - writtenAt > ABANDONED_PROMPT_AGE_MS) {
      this.logger.info(`prompt ${env.id} predates this dispatcher, answering it as abandoned`);
      const body = abandonedPromptReply(Date.now() - writtenAt);
      await this.writeReply(env, { body, intent: "blocker" });
      moveToSent(path, this.sentCodex);
      return;
    }

    // A compact request rides the prompt inbox, so it queues behind a turn.
    if (env.intent === COMPACT_INTENT) {
      const outcome = await this.runCompaction();
      await this.writeReply(env, {
        body: describeCompactOutcome(outcome),
        intent: outcome.kind === "compacted" ? "assessment" : "blocker",
      });
      moveToSent(path, this.sentCodex);
      return;
    }

    // The idle window restarts when a turn starts, so a turn that
    // arrives at the end of the last window is not killed mid-stream.
    // history: #81.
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
      await this.writeReply(env, { body: reply, intent: "assessment" });
      moveToSent(path, this.sentCodex);
      this.appServer.resetIdleTimer();
    } catch (err) {
      const cancelled = classifyFailure(err) === "cancelled";
      if (cancelled) {
        this.logger.info(`dispatch cancelled by user for ${env.id}`);
      } else {
        const msg = err instanceof Error ? err.message : String(err);
        this.logger.error(`dispatch failed for ${env.id}: ${msg}`);
      }
      await this.writeReply(env, {
        body: cancelled ? CANCELLED_REPLY : failedTurnReply(env.chainId, err),
        intent: "blocker",
      });
      moveToSent(path, this.sentCodex);
    }
  }

  private async writeReply(original: Envelope, reply: { body: string; intent: string }): Promise<void> {
    await deliverReply(this.inboxClaude, replyEnvelopeFor(original, reply), this.logger);
  }
}

/** A file's modified time, or now when it cannot be read, so an
 * unreadable prompt never counts as old. */
function mtimeOf(path: string): number {
  try {
    return statSync(path).mtimeMs;
  } catch {
    return Date.now();
  }
}
