import { mkdirSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import type { BridgeTarget } from "../bridgeTypes";
import { errorText } from "../errorText";
import { writeFileAtomic } from "../fs/atomicWrite";
import { FolderWatchSet } from "../fs/folderWatchSet";
import type { OutputChannelLogger } from "../outputChannelLogger";
import { workspaceHash } from "../workspaceHash";
import { ClaimedPrompt } from "./claimedPrompt";
import { parseEnvelope, replyTo, serializeEnvelope, type Envelope, type PromptResult } from "./envelope";
import { mailFolders, type MailFolders } from "./mailFolders";
import { tidyReplies } from "./replyRetention";
import { raiseReturningFlag } from "./returningFlag";

/**
 * Takes the prompts of one backend out of its mailbox, runs them, and puts a reply where Claude finds it.
 * A prompt runs once, in the window that claims it, and gets one reply whatever happens: the backend's,
 * the reason it failed, or that VS Code closed on it. After a crash the next window says that.
 */

const WATCH_DEBOUNCE_MS = 50;
/** The look behind the watcher. It finds a prompt whose event never came or whose window has exited,
 * and watches a folder again that was removed. */
const LOOK_INTERVAL_MS = 5_000;
const TIDY_INTERVAL_MS = 60 * 60_000;

/** A prompt written this long before the mailbox opened is left over from an earlier session. Running
 * it now would surprise whoever sent it. */
const LEFT_OVER_MS = 5 * 60_000;

/** The waits between tries at a reply that couldn't be written. It's the only copy of the answer. */
const REPLY_RETRY_WAITS_MS = [1_000, 5_000, 15_000];

interface PromptMailboxOptions {
  target: BridgeTarget;
  workspacePath: string;
  /** True for a backend that runs one prompt at a time. The oldest goes first and the rest wait. */
  oneAtATime: boolean;
  /** Runs a prompt. What it throws is the reply. `signal` aborts when VS Code closes. */
  run(prompt: Envelope, signal: AbortSignal): Promise<PromptResult>;
  logger: Pick<OutputChannelLogger, "info" | "warn" | "error">;
}

interface RunningPrompt {
  claim: ClaimedPrompt;
  prompt: Envelope;
  controller: AbortController;
  /** The backend's reply, while it can't be written. */
  reply: Envelope | null;
  answered: boolean;
}

export class PromptMailbox {
  private readonly folders: MailFolders;
  private readonly watcher = new FolderWatchSet(() => this.takeWaiting(), WATCH_DEBOUNCE_MS);
  private readonly running = new Set<RunningPrompt>();
  /** Every prompt this window has run. None runs twice, whatever goes wrong with its file, or one that
   * can't be put away would be run and answered without end. */
  private readonly ran = new Set<string>();
  private readonly timers: ReturnType<typeof setInterval>[] = [];
  private readonly openedAt = Date.now();
  private onHold = false;
  private closed = false;

  constructor(private readonly options: PromptMailboxOptions) {
    this.folders = mailFolders(options.target, workspaceHash(options.workspacePath));
  }

  open(): void {
    const look = () => {
      this.watcher.sync([this.folders.prompts], true);
      this.takeWaiting();
    };
    look();
    tidyReplies(this.folders);
    this.timers.push(setInterval(look, LOOK_INTERVAL_MS), setInterval(() => tidyReplies(this.folders), TIDY_INTERVAL_MS));
    for (const timer of this.timers) timer.unref();
  }

  get isBusy(): boolean {
    return this.onHold || this.running.size > 0;
  }

  /** Runs `work` on the backend while no prompt does, or returns null when one is running. Prompts that
   * come meanwhile wait for it. */
  async betweenPrompts<T>(work: () => Promise<T>): Promise<T | null> {
    if (this.closed || this.isBusy) return null;
    this.onHold = true;
    try {
      return await work();
    } finally {
      this.onHold = false;
      this.takeWaiting();
    }
  }

  /** Answers what is running as cancelled, all in one go. VS Code waits for no promise when it closes. */
  close(): void {
    this.closed = true;
    for (const timer of this.timers) clearInterval(timer);
    this.watcher.close();
    for (const entry of this.running) {
      entry.controller.abort();
      if (entry.answered) continue;
      this.deliver(entry, entry.reply ?? replyTo(entry.prompt, { body: cancelledReply(entry.prompt), error: true }));
      this.finish(entry);
    }
  }

  private takeWaiting(): void {
    for (const path of this.waitingPrompts()) {
      if (this.closed || this.onHold || (this.options.oneAtATime && this.running.size > 0)) return;
      const claim = ClaimedPrompt.take(path);
      if (claim === null) continue;
      if (this.ran.has(path)) {
        claim.retire();
        continue;
      }
      const prompt = this.read(claim);
      if (prompt === null) continue;
      this.ran.add(path);
      void this.answer(claim, prompt);
    }
  }

  /** The prompts in the folder, the oldest first. */
  private waitingPrompts(): string[] {
    try {
      return readdirSync(this.folders.prompts)
        .filter((name) => name.endsWith(".md"))
        .map((name) => join(this.folders.prompts, name))
        .map((path) => ({ path, writtenAt: writtenAt(path) }))
        .sort((a, b) => a.writtenAt - b.writtenAt)
        .map(({ path }) => path);
    } catch {
      return [];
    }
  }

  /** The prompt, or null when it can't run now. What is no prompt for this backend never can, and
   * leaves the folder. A file that can't be read is tried again. */
  private read(claim: ClaimedPrompt): Envelope | null {
    let text: string;
    try {
      text = readFileSync(claim.path, "utf8");
    } catch {
      claim.release();
      return null;
    }
    const prompt = parseEnvelope(text);
    if (prompt?.kind === "outbound" && prompt.target === this.options.target) return prompt;
    this.options.logger.warn(`${claim.path} is no prompt for ${this.options.target}, so it was removed`);
    claim.retire();
    return null;
  }

  private async answer(claim: ClaimedPrompt, prompt: Envelope): Promise<void> {
    const entry: RunningPrompt = { claim, prompt, controller: new AbortController(), reply: null, answered: false };
    this.running.add(entry);
    try {
      const result = await this.resultOf(entry);
      entry.reply = replyTo(prompt, result);
      for (const waitMs of [0, ...REPLY_RETRY_WAITS_MS]) {
        if (waitMs > 0) await new Promise((resolve) => setTimeout(resolve, waitMs).unref());
        if (entry.answered || this.deliver(entry, entry.reply)) return;
      }
      this.options.logger.error(`the reply to prompt ${prompt.id} couldn't be written, so it is lost`);
    } finally {
      this.finish(entry);
      this.takeWaiting();
    }
  }

  private async resultOf({ claim, prompt, controller }: RunningPrompt): Promise<PromptResult> {
    if (claim.wasBegun) {
      this.options.logger.warn(`the window that ran prompt ${prompt.id} is gone, so it doesn't run again`);
      return { body: cancelledReply(prompt), error: true };
    }
    const age = this.openedAt - writtenAt(claim.path);
    if (age > LEFT_OVER_MS) {
      this.options.logger.info(`prompt ${prompt.id} is from an earlier session, so it doesn't run`);
      return { body: leftOverReply(age), error: true };
    }
    try {
      return await this.options.run(prompt, controller.signal);
    } catch (err) {
      return { body: `[Dispatch failed: ${errorText(err)}]`, error: true };
    }
  }

  /** Puts a reply where Claude looks for it. False when it couldn't be written. */
  private deliver(entry: RunningPrompt, reply: Envelope): boolean {
    const path = join(this.folders.replies, `${reply.id}.md`);
    try {
      // Made each time, since a reset can remove the folder while a prompt runs.
      mkdirSync(this.folders.replies, { recursive: true });
    } catch {
      return false;
    }
    if (!writeFileAtomic(path, serializeEnvelope(reply))) return false;
    entry.answered = true;
    if (!reply.error) raiseReturningFlag(workspaceHash(this.options.workspacePath));
    return true;
  }

  private finish(entry: RunningPrompt): void {
    if (this.running.delete(entry)) entry.claim.retire();
  }
}

/** When a file was written. One that can't be read counts as new, so it's never taken for a left-over. */
function writtenAt(path: string): number {
  try {
    return statSync(path).mtimeMs;
  } catch {
    return Date.now();
  }
}

function leftOverReply(ageMs: number): string {
  return (
    `Abandoned. This prompt was queued ${Math.round(ageMs / 60_000)} minutes before the bridge in this VS Code window started, and nothing ran it. ` +
    "It was retired instead of being run now. Send it again if it is still wanted."
  );
}

function cancelledReply(prompt: Envelope): string {
  const backend = prompt.alias ?? (prompt.target === "codex" ? "Codex" : prompt.target);
  return (
    `[Dispatch cancelled by VS Code shutdown.]\n\nVS Code closed or reloaded while ${backend} was working on this prompt, so the bridge has no reply. ` +
    `Some of the work may be done all the same. Look at what is there before you send the prompt again.`
  );
}
