import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import * as vscode from "vscode";
import type { BridgeTarget } from "../bridgeTypes";
import { refreshClaim, releaseClaim, tryAcquireClaim } from "../fs/claimFile";
import { FolderWatchSet } from "../fs/folderWatchSet";
import { buildInboundEnvelope, parseEnvelope, type Envelope } from "../inbox/envelope";
import { outboundDir } from "../inbox/inboxPaths";
import { REPLY_RETRY_WAITS_MS, writeInbound } from "../inbox/inboxWriter";
import type { OutputChannelLogger } from "../outputChannelLogger";
import type { BackendDispatcher, DispatchResult } from "./dispatcherTypes";
import {
  isHandledPrompt,
  PROMPT_CLAIM_TTL_MS,
  promptClaimPath,
  redeliverNotices,
  retirePrompt,
  shutdownReply,
  sweepStaleOutboundEnvelopes,
  writeReturningFlag,
} from "./outboundEnvelopeIO";

/**
 * Watches the dispatch folder of each registered target, hands every
 * new prompt envelope to that target's `BackendDispatcher.run`, and
 * writes the reply envelope `wat321_bridge()` drains. Codex is not
 * served here: its own dispatcher owns the Epic Handshake mailbox.
 * A prompt is claimed before it runs, so windows sharing a workspace
 * run it once, and it is answered once, by its runner or by shutdown.
 */

const WATCH_DEBOUNCE_MS = 50;
/** The poll behind the watchers. It re-attaches one that failed or
 * lost its folder, and finds a prompt whose event never came or whose
 * window exited. */
const RECOVERY_POLL_MS = 5_000;
/** A dispatch can outlast its claim's TTL, so its window restamps the
 * claim while it runs. */
const PROMPT_CLAIM_REFRESH_MS = 5 * 60_000;

/** How long `dispose()` waits for the dispatchers to shut down, so a
 * hung backend cannot hold up VS Code's exit. */
const SHUTDOWN_CAP_MS = 3_000;

interface InFlight {
  envelope: Envelope;
  controller: AbortController;
  outboundPath: string;
  workspacePath: string;
  keepClaim: ReturnType<typeof setInterval>;
  /** The runner's reply, held while the inbox refuses it. */
  reply: Envelope | null;
  /** True once the dispatch is answered and its prompt retired. */
  closed: boolean;
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms).unref?.();
  });
}

export class OutboundWatcher implements vscode.Disposable {
  private readonly watchers = new FolderWatchSet(() => this.pollOnce(), WATCH_DEBOUNCE_MS);
  private recoveryTimer: ReturnType<typeof setInterval> | null = null;
  /** Keyed by prompt path. */
  private inFlight = new Map<string, InFlight>();
  private shuttingDown = false;
  private dispatchers = new Map<BridgeTarget, BackendDispatcher>();

  constructor(private readonly logger: Pick<OutputChannelLogger, "warn" | "error">) {}

  /** Register a target's dispatcher. Every registration comes before
   * `start()`. */
  register(dispatcher: BackendDispatcher): void {
    this.dispatchers.set(dispatcher.target, dispatcher);
  }

  /** Retire the prompts an earlier session left, then watch every
   * registered target's dispatch folder for the active workspace. */
  start(): void {
    if (this.shuttingDown) return;
    const workspacePath = this.activeWorkspace();
    this.syncWatchers(workspacePath);
    if (workspacePath !== null) {
      const refused = sweepStaleOutboundEnvelopes(workspacePath, this.outboundDirs(workspacePath));
      if (refused.length > 0) {
        void redeliverNotices(refused, workspacePath).then((lost) => {
          if (lost > 0) this.logger.error(`the inbox refused ${lost} notice(s) of an abandoned dispatch, so they are lost`);
        });
      }
    }
    this.pollOnce();
    this.recoveryTimer = setInterval(() => {
      this.syncWatchers(this.activeWorkspace());
      this.pollOnce();
    }, RECOVERY_POLL_MS);
    this.recoveryTimer.unref?.();
  }

  async dispose(): Promise<void> {
    this.shuttingDown = true;
    if (this.recoveryTimer !== null) {
      clearInterval(this.recoveryTimer);
      this.recoveryTimer = null;
    }
    this.watchers.close();

    for (const entry of Array.from(this.inFlight.values())) {
      try {
        entry.controller.abort();
      } catch {
        // best-effort
      }
      // A reply the inbox refused goes out in place of the cancellation.
      const reply = entry.reply ?? shutdownReply(entry.envelope, entry.workspacePath);
      if (!this.deliver(entry, reply)) this.close(entry);
    }

    let cap: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([
      Promise.all(
        Array.from(this.dispatchers.values()).map((d) =>
          d.shutdown().catch(() => undefined)
        )
      ),
      new Promise<void>((resolve) => {
        cap = setTimeout(resolve, SHUTDOWN_CAP_MS);
      }),
    ]);
    clearTimeout(cap);
  }

  private activeWorkspace(): string | null {
    return vscode.workspace.workspaceFolders?.[0]?.uri.fsPath ?? null;
  }

  private outboundDirs(workspacePath: string): { target: BridgeTarget; dir: string }[] {
    return Array.from(this.dispatchers.keys(), (target) => ({
      target,
      dir: outboundDir(target, workspacePath),
    }));
  }

  private syncWatchers(workspacePath: string | null): void {
    const dirs = workspacePath !== null ? this.outboundDirs(workspacePath).map((d) => d.dir) : [];
    this.watchers.sync(dirs, true);
  }

  /** Hand every prompt no window has claimed to its dispatcher. Safe
   * to call again at any time. */
  private pollOnce(): void {
    if (this.shuttingDown) return;
    const workspacePath = this.activeWorkspace();
    if (workspacePath === null) return;

    for (const { target, dir } of this.outboundDirs(workspacePath)) {
      const dispatcher = this.dispatchers.get(target);
      if (!dispatcher || !dispatcher.isAccepting()) continue;

      let filenames: string[];
      try {
        filenames = readdirSync(dir).filter((f) => f.endsWith(".md"));
      } catch {
        continue;
      }

      for (const filename of filenames) {
        const outboundPath = join(dir, filename);
        if (this.inFlight.has(outboundPath) || isHandledPrompt(target, outboundPath, workspacePath)) continue;
        // Windows on the same workspace share this folder. The claim
        // comes before the read, and the loser skips the prompt.
        const claimPath = promptClaimPath(outboundPath);
        if (!tryAcquireClaim(claimPath, PROMPT_CLAIM_TTL_MS)) continue;
        const envelope = this.readPrompt(target, outboundPath, workspacePath);
        if (envelope === null) {
          releaseClaim(claimPath);
          continue;
        }
        void this.runOne(dispatcher, envelope, outboundPath, workspacePath);
      }
    }
  }

  /** The prompt at `outboundPath`, or null when it cannot run now. One
   * that reads but is not an envelope for `target` can never run from
   * this folder and is retired. One that does not read waits for the
   * next poll. */
  private readPrompt(
    target: BridgeTarget,
    outboundPath: string,
    workspacePath: string
  ): Envelope | null {
    let raw: string;
    try {
      raw = readFileSync(outboundPath, "utf8");
    } catch {
      return null;
    }
    const envelope = parseEnvelope(raw);
    if (envelope !== null && envelope.target === target) return envelope;
    this.logger.warn(`a file in the ${target} dispatch folder is not a ${target} prompt, retiring it`);
    retirePrompt(target, outboundPath, workspacePath);
    return null;
  }

  /** Caller holds the prompt's claim. */
  private async runOne(
    dispatcher: BackendDispatcher,
    envelope: Envelope,
    outboundPath: string,
    workspacePath: string
  ): Promise<void> {
    const claimPath = promptClaimPath(outboundPath);
    const keepClaim = setInterval(() => refreshClaim(claimPath), PROMPT_CLAIM_REFRESH_MS);
    keepClaim.unref?.();
    const entry: InFlight = {
      envelope,
      controller: new AbortController(),
      outboundPath,
      workspacePath,
      keepClaim,
      reply: null,
      closed: false,
    };
    this.inFlight.set(outboundPath, entry);

    let result: DispatchResult;
    try {
      result = await dispatcher.run({ envelope, workspacePath, signal: entry.controller.signal });
    } catch (err) {
      result = {
        body: `[Dispatch handler threw: ${
          err instanceof Error ? err.message : String(err)
        }]`,
        error: true,
      };
    }
    // Shutdown answers each dispatch it aborts, and that answer stands.
    if (entry.closed) return;

    entry.reply = buildInboundEnvelope({
      target: envelope.target,
      body: result.body,
      replyToId: envelope.id,
      workspacePath,
      alias: result.alias ?? envelope.alias,
      error: result.error,
    });
    for (const waitMs of [0, ...REPLY_RETRY_WAITS_MS]) {
      if (waitMs > 0) await delay(waitMs);
      if (entry.closed) return;
      if (this.deliver(entry, entry.reply)) {
        // A failed dispatch plays no return beat.
        if (!result.error) writeReturningFlag(workspacePath);
        return;
      }
    }
    this.logger.error(`the inbox refused the reply to dispatch ${envelope.id}, so it is lost`);
    this.close(entry);
  }

  /** Write a dispatch's reply and retire its prompt. False when the
   * inbox refused the reply, which leaves the dispatch open. */
  private deliver(entry: InFlight, reply: Envelope): boolean {
    if (writeInbound(reply, entry.workspacePath) === null) return false;
    this.close(entry);
    return true;
  }

  /** Retire a dispatch's prompt and release its claim, so no window
   * runs it again. */
  private close(entry: InFlight): void {
    entry.closed = true;
    clearInterval(entry.keepClaim);
    retirePrompt(entry.envelope.target, entry.outboundPath, entry.workspacePath);
    releaseClaim(promptClaimPath(entry.outboundPath));
    this.inFlight.delete(entry.outboundPath);
  }
}
