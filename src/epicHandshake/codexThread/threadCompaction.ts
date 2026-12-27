import { errorText } from "../../engine/errorText";
import type { AppServerClient } from "../appServer/appServerClient";
import type { TurnInterruptParams } from "../appServer/protocol";
import type { EpicHandshakeLogger } from "../epicHandshakeLogger";
import { UserCancelError } from "../codexTurn/failureClassifier";
import {
  clearInFlightFlag,
  consumeCancelFlag,
  writeInFlightFlag,
  writeSuppressCodexToast,
} from "../codexTurn/turnFlags";
import { loadBridgeThreadRecord } from "./threadRecord";

/**
 * Compacts the bridge's session in place: Codex puts its own summary where the history was. It answers the
 * request at once and does the work as a turn, and until that ends it refuses any prompt.
 */

/** Codex summarizes on its servers, so a long session takes minutes. */
const COMPACT_TIMEOUT_MS = 5 * 60_000;
const COMPACT_POLL_MS = 500;
/** How long a stopped one may take to end. */
const STOP_GRACE_MS = 10_000;
/** The flag that says busy counts as left behind when it's old. */
const BUSY_RESTAMP_MS = 60_000;

export type CompactOutcome =
  | { kind: "compacted"; sessionCounter: number }
  | { kind: "no-session" }
  | { kind: "busy" }
  | { kind: "failed"; message: string };

interface TurnEvent {
  threadId?: string;
  turn?: {
    id?: string;
    status?: string;
    error?: { message?: string } | null;
  };
}

/** Runs it to its end, also a bad one: a failure, a cancel, a dead app-server or the time limit. After a
 * cancel it still waits for Codex to stop, or the next prompt would be refused. The caller says busy. */
export function runCompactTurn(
  client: AppServerClient,
  threadId: string,
  workspacePath: string
): Promise<void> {
  return new Promise((resolve, reject) => {
    let settled = false;
    // The first turn from here on is this one. Its id tells it from an earlier one that ends late, and is
    // what a cancel has to name.
    let compactTurnId: string | null = null;
    let stopError: Error | null = null;
    let stopGrace: ReturnType<typeof setTimeout> | null = null;

    const settle = (fn: () => void): void => {
      if (settled) return;
      settled = true;
      startedSub.dispose();
      completedSub.dispose();
      clearInterval(poll);
      clearInterval(keepBusy);
      clearTimeout(ceiling);
      if (stopGrace !== null) clearTimeout(stopGrace);
      fn();
    };
    const interrupt = (): void => {
      if (compactTurnId === null) return;
      const params: TurnInterruptParams = { threadId, turnId: compactTurnId };
      client.sendRequest("turn/interrupt", params).catch(() => {
        // It ends after the time above, then.
      });
    };
    const stop = (error: Error): void => {
      if (stopError !== null) return;
      stopError = error;
      interrupt();
      stopGrace = setTimeout(() => settle(() => reject(error)), STOP_GRACE_MS);
    };

    const startedSub = client.onNotification("turn/started", (params) => {
      const event = params as TurnEvent;
      if (event.threadId !== threadId || compactTurnId !== null) return;
      compactTurnId = event.turn?.id ?? null;
      // The cancel came before the id.
      if (stopError !== null) interrupt();
    });
    const completedSub = client.onNotification("turn/completed", (params) => {
      const event = params as TurnEvent;
      if (event.threadId !== threadId) return;
      if (compactTurnId !== null && event.turn?.id !== compactTurnId) return;
      if (event.turn?.status === "completed") {
        settle(resolve);
        return;
      }
      const failure =
        stopError ??
        new Error(event.turn?.error?.message ?? `turn ${event.turn?.status ?? "ended"}`);
      settle(() => reject(failure));
    });

    const poll = setInterval(() => {
      if (consumeCancelFlag(workspacePath)) {
        stop(new UserCancelError());
      } else if (!client.isAlive) {
        settle(() => reject(new Error("Codex stopped before the compaction finished")));
      }
    }, COMPACT_POLL_MS);
    const keepBusy = setInterval(() => writeInFlightFlag(workspacePath), BUSY_RESTAMP_MS);
    keepBusy.unref?.();
    const ceiling = setTimeout(
      () => stop(new Error(`Codex did not finish within ${COMPACT_TIMEOUT_MS / 60_000} minutes`)),
      COMPACT_TIMEOUT_MS
    );

    client.sendRequest("thread/compact/start", { threadId }).catch((err) => {
      settle(() => reject(err instanceof Error ? err : new Error(String(err))));
    });
  });
}

/** For the menu and for Claude's script. A failure isn't counted against the session, which may well answer
 * the next prompt. */
export async function compactBridgeThread(args: {
  workspacePath: string;
  logger: EpicHandshakeLogger;
  ensureClient: () => Promise<AppServerClient>;
}): Promise<CompactOutcome> {
  const { workspacePath, logger, ensureClient } = args;
  const record = loadBridgeThreadRecord(workspacePath);
  const threadId = record.threadId;
  if (threadId === null) return { kind: "no-session" };

  const startedAt = Date.now();
  writeInFlightFlag(workspacePath);
  try {
    const client = await ensureClient();
    // A session that wasn't loaded can come up on another model than its own.
    await client.sendRequest("thread/resume", {
      threadId,
      ...(record.model ? { model: record.model } : {}),
    });
    await runCompactTurn(client, threadId, workspacePath);
  } catch (err) {
    const message = errorText(err);
    logger.warn(`[compact] S${record.sessionCounter} not compacted: ${message}`);
    return { kind: "failed", message };
  } finally {
    clearInFlightFlag(workspacePath);
  }
  // Codex tells of this turn as well.
  writeSuppressCodexToast(workspacePath);
  logger.info(
    `[compact] S${record.sessionCounter} compacted in ${Date.now() - startedAt}ms`
  );
  return { kind: "compacted", sessionCounter: record.sessionCounter };
}

export function describeCompactOutcome(outcome: CompactOutcome): string {
  switch (outcome.kind) {
    case "compacted":
      return `Codex session S${outcome.sessionCounter} compacted. The next prompt continues on its summary.`;
    case "no-session":
      return "There is no Codex session to compact yet. One starts on the next prompt.";
    case "busy":
      return "Codex is busy with a turn. Compact once it finishes.";
    case "failed":
      return `Codex could not compact the session: ${outcome.message}`;
  }
}
