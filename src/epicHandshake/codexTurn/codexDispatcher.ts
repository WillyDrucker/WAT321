import { join } from "node:path";
import { errorText } from "../../engine/errorText";
import { removeFolder } from "../../engine/fs/remove";
import { COMPACT_INTENT, type Envelope, type PromptResult } from "../../engine/mailbox/envelope";
import { PromptMailbox } from "../../engine/mailbox/promptMailbox";
import { EPIC_HANDSHAKE_DIR } from "../../engine/wat321Paths";
import { AppServerLifecycle } from "../appServer/appServerLifecycle";
import { showStoredCatalog } from "../codexSettings/codexCatalogRefresh";
import { compactBridgeThread, describeCompactOutcome, type CompactOutcome } from "../codexThread/threadCompaction";
import type { EpicHandshakeLogger } from "../epicHandshakeLogger";
import { dispatchTurn } from "./codexTurnDispatch";
import { classifyFailure } from "./failureClassifier";

/**
 * Codex's side of the bridge: takes one prompt after the other out of the project's mailbox and runs it as a
 * turn, on an app-server that stays up between them.
 */
export class CodexDispatcher {
  private readonly appServer: AppServerLifecycle;
  private readonly mailbox: PromptMailbox;

  constructor(
    private readonly workspacePath: string,
    private readonly logger: EpicHandshakeLogger
  ) {
    this.appServer = new AppServerLifecycle(logger, () => this.mailbox.isBusy);
    this.mailbox = new PromptMailbox({
      target: "codex",
      workspacePath,
      oneAtATime: true,
      run: (prompt) => this.run(prompt),
      logger,
    });
  }

  start(): void {
    this.logger.info(`codex dispatcher started for ${this.workspacePath}`);
    removeHandledPrompts();
    this.mailbox.open();
    void showStoredCatalog(this.logger);
  }

  prewarm(): Promise<void> {
    return this.appServer.prewarm();
  }

  forceRestart(): void {
    this.appServer.forceRestart();
  }

  async compactSession(): Promise<CompactOutcome> {
    return (await this.mailbox.betweenPrompts(() => this.compact())) ?? { kind: "busy" };
  }

  /** The mailbox goes first, so a turn that's cut short here is answered as cancelled and not as failed. */
  async stop(): Promise<void> {
    this.mailbox.close();
    await this.appServer.stop();
  }

  private async run(prompt: Envelope): Promise<PromptResult> {
    if (prompt.intent === COMPACT_INTENT) {
      const outcome = await this.compact();
      return { body: describeCompactOutcome(outcome), error: outcome.kind !== "compacted" };
    }
    // Or the app-server's time could run out in the middle of the turn.
    this.appServer.resetIdleTimer();
    try {
      const reply = await dispatchTurn(
        {
          workspacePath: this.workspacePath,
          logger: this.logger,
          ensureClient: () => this.appServer.ensureClient(),
          forceRestart: () => this.appServer.forceRestart(),
        },
        prompt
      );
      return { body: reply };
    } catch (err) {
      if (classifyFailure(err) === "cancelled") {
        this.logger.info(`prompt ${prompt.id} was cancelled by the user`);
        return { body: CANCELLED_REPLY, error: true };
      }
      this.logger.error(`prompt ${prompt.id} failed: ${errorText(err)}`);
      return { body: failedTurnReply(prompt.id, err), error: true };
    } finally {
      this.appServer.resetIdleTimer();
    }
  }

  private async compact(): Promise<CompactOutcome> {
    this.appServer.resetIdleTimer();
    const outcome = await compactBridgeThread({
      workspacePath: this.workspacePath,
      logger: this.logger,
      ensureClient: () => this.appServer.ensureClient(),
    });
    this.appServer.resetIdleTimer();
    return outcome;
  }
}

/** Older versions kept the prompts they had answered. */
function removeHandledPrompts(): void {
  removeFolder(join(EPIC_HANDSHAKE_DIR, "sent", "codex"));
}

// These answers go to an AI that can't see the log, so each one says what happened and what to do next.

const CANCELLED_REPLY =
  "Cancelled by user. Codex was interrupted before it replied. Work it finished before the interrupt may already be on disk.";

/** Often the work is done and only the answer got lost, so it says to look for that first. */
function failedTurnReply(promptId: string, err: unknown): string {
  const message = errorText(err);
  const reason = message.split("\n")[0].slice(0, 300).replace(/\.+$/, "");
  return (
    `Codex bridge turn ended without a reply payload (dispatch ${promptId}). Reason: ${reason}. ` +
    "Codex's underlying work may still have landed on disk - check the workspace for new files / commits / artifacts, and check `wat321_bridge()` for a late reply, before treating this as a failure. " +
    "Re-issue only if nothing landed, since re-issuing while the turn may still be running starts a parallel turn. To recover bridge state, pick Restart Epic Handshake Bridge from the status bar. " +
    "The WAT321: Epic Handshake output channel has the full error detail."
  );
}
