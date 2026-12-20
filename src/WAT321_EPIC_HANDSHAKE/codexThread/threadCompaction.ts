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
 * Compacts the bridge's Codex thread in place: same thread, same S<N>,
 * its history replaced by Codex's own summary. `thread/compact/start`
 * answers at once and the work runs as a turn of its own, so "done" is
 * that turn's `turn/completed`. A prompt sent before it is refused.
 */

/** Longest one compaction may run before it is interrupted and reported
 * as failed. Codex summarizes remotely, so the time tracks session size. */
const COMPACT_TIMEOUT_MS = 5 * 60_000;
const COMPACT_POLL_MS = 500;
/** How long a stopped compaction may take to report that it ended. */
const STOP_GRACE_MS = 10_000;
/** How often a running compaction restamps the in-flight flag. The busy
 * check reads that flag by age, and a compaction can outlast it. */
const BUSY_RESTAMP_MS = 60_000;

export type CompactOutcome =
  | { kind: "compacted"; sessionCounter: number }
  | { kind: "no-session" }
  | { kind: "busy" }
  | { kind: "failed"; message: string };

/** The `turn/started` and `turn/completed` fields a compaction reads. */
interface TurnEvent {
  threadId?: string;
  turn?: {
    id?: string;
    status?: string;
    error?: { message?: string } | null;
  };
}

/** Run one compaction turn on `threadId` and settle when Codex ends it.
 * Rejects on a failed turn, the user's cancel, a dead app-server, or the
 * ceiling. A stop interrupts and still waits for the turn to end, since
 * a thread released mid-compaction refuses the next prompt. The caller
 * sets and clears the in-flight flag, and this keeps it fresh. */
export function runCompactTurn(
  client: AppServerClient,
  threadId: string,
  workspacePath: string
): Promise<void> {
  return new Promise((resolve, reject) => {
    let settled = false;
    // Ours is the first turn the thread starts once we are listening.
    // Its id is what an interrupt has to name, and it keeps a late
    // `turn/completed` from an earlier turn from ending this one.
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
        // best-effort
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
      // A stop that arrived before the id did could not be sent yet.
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

/** Compact this workspace's active bridge session between turns. Never
 * throws: every way it can go is a `CompactOutcome`. It leaves the
 * failure counter alone, since a compaction that fails says nothing
 * about whether the thread can still run a turn. */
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
    // The compaction runs on whatever model the thread holds, and a
    // thread resumed cold does not always hold the session's. Naming
    // the pin here keeps the summary on the model the turns use.
    await client.sendRequest("thread/resume", {
      threadId,
      ...(record.model ? { model: record.model } : {}),
    });
    await runCompactTurn(client, threadId, workspacePath);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    logger.warn(`[compact] S${record.sessionCounter} not compacted: ${message}`);
    return { kind: "failed", message };
  } finally {
    clearInFlightFlag(workspacePath);
  }
  // The compaction lands in the rollout like any finished turn, and the
  // caller reports it, so Codex's own completion toast would be a repeat.
  writeSuppressCodexToast(workspacePath);
  logger.info(
    `[compact] S${record.sessionCounter} compacted in ${Date.now() - startedAt}ms`
  );
  return { kind: "compacted", sessionCounter: record.sessionCounter };
}

/** One line a person can read, for the toast and for the reply the
 * compact script prints. */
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
