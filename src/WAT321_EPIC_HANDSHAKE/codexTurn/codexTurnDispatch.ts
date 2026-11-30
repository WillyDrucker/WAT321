import type { AppServerClient } from "../appServer/appServerClient";
import type { Envelope } from "./envelope";
import type { EpicHandshakeLogger } from "../epicHandshakeLogger";
import { classifyFailure } from "./failureClassifier";
import { tryRolloutRecovery } from "./rolloutRecovery";
import { findRolloutPath } from "../codexThread/sessionRecovery";
import { runCompactTurn } from "../codexThread/threadCompaction";
import {
  noteFailure,
  noteSuccess,
  rotateThreadRecord,
  spawnFreshThread,
} from "../codexThread/threadLifecycle";
import { ensureReadyThread } from "../codexThread/threadReadiness";
import {
  clearInFlightFlag,
  clearProcessingFlag,
  writeInFlightFlag,
  writeReturningFlag,
  writeSuppressCodexToast,
} from "./turnFlags";
import { createFreshnessGate } from "./turnRecovery";
import { runTurnOnce } from "./turnRunner";
import { currentWaitMode } from "./waitMode";

/**
 * Per-envelope dispatch into Codex. `threadReadiness.ts` gets the
 * thread into a resumable state first. This module then runs the
 * turn with compact and late-rotation retries, does the success
 * accounting, and absorbs "Codex committed the reply but the marshal
 * step threw" failures by recovering the reply from the rollout.
 *
 * `codexDispatcher.ts` owns inbox-watching and lifecycle and calls
 * this orchestration from one site (`processEnvelope`).
 */

interface DispatchDeps {
  workspacePath: string;
  wsHash: string;
  logger: EpicHandshakeLogger;
  ensureClient: () => Promise<AppServerClient>;
  forceRestart: () => void;
}

/** Drive one envelope all the way through Codex and return the
 * assistant reply text. Throws when the turn fails AND no late
 * reply was recovered from the rollout. */
export async function dispatchTurn(
  deps: DispatchDeps,
  env: Envelope
): Promise<string> {
  const { workspacePath, logger, ensureClient, forceRestart } = deps;
  const dispatchStart = Date.now();
  const client = await ensureClient();
  const clientReady = Date.now();
  let { threadId, record } = await ensureReadyThread({
    client,
    workspacePath,
    logger,
  });
  const threadReady = Date.now();

  // Freshness gate for reply recovery in the outer catch below, seeded
  // once threadId is known so the catch can tell a reply committed
  // during THIS turn from stale text already in the rollout.
  const freshness = createFreshnessGate(findRolloutPath(threadId), () =>
    findRolloutPath(threadId)
  );

  try {
    writeInFlightFlag(workspacePath);
    let result: string;
    try {
      result = await runTurnWithCompactRetry(deps, client, threadId, env);
    } catch (err) {
      // Late rotation: thread/resume can succeed (Codex's app-server
      // has the thread cached), but turn/start then fails with "no
      // rollout found for thread id ..." when the rollout file on
      // disk is gone (manual delete, sibling Codex VS Code instance).
      // Treat like a resume-time rotate: rotate, spawn fresh, retry
      // once. Without this the user sees a raw "Codex bridge error"
      // reply for every prompt until they pick Reset from the menu.
      const cls = classifyFailure(err);
      if (cls !== "rotate") throw err;
      const msg = err instanceof Error ? err.message : String(err);
      logger.error(`runTurn rotate (${msg}); rotating + spawning fresh thread for retry`);
      record = rotateThreadRecord(record, workspacePath);
      const spawned = await spawnFreshThread({
        client,
        record,
        workspacePath,
        logger,
      });
      threadId = spawned.threadId;
      record = spawned.record;
      result = await runTurnWithCompactRetry(deps, client, threadId, env);
    }
    const turnEnd = Date.now();
    noteSuccess(record);
    logger.info(
      `[timing] turn ok client_setup=${clientReady - dispatchStart}ms thread_setup=${threadReady - clientReady}ms turn=${turnEnd - threadReady}ms total=${turnEnd - dispatchStart}ms`
    );
    clearProcessingFlag(workspacePath);
    clearInFlightFlag(workspacePath);
    writeReturningFlag(workspacePath);
    return result;
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    // User cancellations are intentional stops, not failures. Don't
    // bump the consecutive-failure counter or stash lastError. Still
    // clear flags and propagate so the reply path writes "cancelled
    // by user" back to Claude cleanly.
    if (msg !== "cancelled by user") {
      // Reply-marshal failures can fire AFTER Codex committed the
      // reply to the rollout. Try a recovery pass with the seed
      // comparison before declaring failure. Freshness gated so stale
      // prior-turn text never gets delivered as ours.
      const recovered = tryRolloutRecovery(findRolloutPath(threadId));
      if (recovered !== null && freshness.isFreshText(recovered)) {
        logger.info(
          `[recover] dispatch catch absorbed throw (chain ${env.chainId}); rollout has fresh reply len=${recovered.length}, delivering instead of blocker`
        );
        noteSuccess(record);
        writeSuppressCodexToast(workspacePath);
        clearProcessingFlag(workspacePath);
        clearInFlightFlag(workspacePath);
        writeReturningFlag(workspacePath);
        return recovered;
      }
      noteFailure(record, msg);
    } else {
      // Cancel is best-effort: turn/interrupt may not have delivered
      // if the codex child was wedged. Force-restart so the next
      // dispatch starts on a fresh process. Cheap, idempotent.
      forceRestart();
    }
    clearProcessingFlag(workspacePath);
    clearInFlightFlag(workspacePath);
    throw err;
  }
}

/** Dispatch a turn with compact-on-context-window-exceeded retry.
 * Same threadId, same S<N> name, same user-visible session -
 * compaction is a repair, not a reset. */
async function runTurnWithCompactRetry(
  deps: DispatchDeps,
  client: AppServerClient,
  threadId: string,
  env: Envelope
): Promise<string> {
  const { workspacePath, wsHash, logger } = deps;
  // Wait mode resolution: prefer the envelope's `wait_mode` field
  // (per-call args from the MCP caller) - fall back to the sticky
  // flag for back-compat with older MCP servers. Wait mode is locked
  // during in-flight turns (menu guard) so the snapshot holds for
  // the full turn even if the user flips the toggle.
  const waitMode = env.waitMode ?? currentWaitMode(workspacePath);
  const opts = {
    client,
    threadId,
    env,
    workspacePath,
    wsHash,
    logger,
    waitMode,
  };
  try {
    return await runTurnOnce(opts);
  } catch (err) {
    if (classifyFailure(err) !== "compact") throw err;
    const msg = err instanceof Error ? err.message : String(err);
    logger.info(`turn hit context limit (${msg}); running thread/compact/start`);
    try {
      // Waits for the compaction turn itself. The request answers at
      // once, and a retry sent before Codex finishes is refused.
      await runCompactTurn(client, threadId, workspacePath);
    } catch (cerr) {
      const cmsg = cerr instanceof Error ? cerr.message : String(cerr);
      logger.error(`compact failed: ${cmsg}`);
      // A cancel has to surface as one, so the turn ends as cancelled.
      if (cmsg === "cancelled by user") throw cerr;
      throw err; // original error is more informative
    }
    logger.info(`compact complete; retrying turn on same thread`);
    return await runTurnOnce(opts);
  }
}
