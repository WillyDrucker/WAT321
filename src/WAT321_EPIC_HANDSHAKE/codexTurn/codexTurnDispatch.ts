import type { AppServerClient } from "../appServer/appServerClient";
import type { Envelope } from "./envelope";
import type { EpicHandshakeLogger } from "../epicHandshakeLogger";
import { classifyFailure } from "./failureClassifier";
import { findRolloutPath } from "../codexThread/rolloutFiles";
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
import { openTurnRollout, type TurnRollout } from "./turnRollout";
import { runTurnOnce } from "./turnRunner";
import { currentWaitMode } from "./waitMode";

/**
 * Takes one envelope through Codex: readies the thread, runs the turn
 * with one compact retry and one rotation retry, keeps the thread's
 * success and failure count, and recovers a reply Codex committed to
 * the rollout when the turn threw on the way back.
 */

interface DispatchDeps {
  workspacePath: string;
  wsHash: string;
  logger: EpicHandshakeLogger;
  ensureClient: () => Promise<AppServerClient>;
  forceRestart: () => void;
}

/** Run one envelope and return the reply text. Throws when the turn
 * fails and its rollout holds no reply either. */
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

  // Each attempt opens its own view of the rollout as it starts, so the
  // catch below reads only what the last attempt wrote.
  const lastAttempt: { rollout: TurnRollout | null } = { rollout: null };
  const openAttemptRollout = (): TurnRollout => {
    const attemptThread = threadId;
    const rollout = openTurnRollout(() => findRolloutPath(attemptThread));
    lastAttempt.rollout = rollout;
    return rollout;
  };

  /** Success accounting for a normal reply and a recovered one. */
  const delivered = (text: string): string => {
    noteSuccess(record);
    clearProcessingFlag(workspacePath);
    clearInFlightFlag(workspacePath);
    writeReturningFlag(workspacePath);
    return text;
  };

  try {
    writeInFlightFlag(workspacePath);
    let result: string;
    try {
      result = await runTurnWithCompactRetry(deps, client, threadId, env, openAttemptRollout);
    } catch (err) {
      // Resume can succeed from the app-server's cache while the
      // rollout is gone from disk, so a missing thread can first show
      // at `turn/start`. Same answer as at resume: rotate, spawn
      // fresh, and retry once.
      if (classifyFailure(err) !== "rotate") throw err;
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
      result = await runTurnWithCompactRetry(deps, client, threadId, env, openAttemptRollout);
    }
    const turnEnd = Date.now();
    logger.info(
      `[timing] turn ok client_setup=${clientReady - dispatchStart}ms thread_setup=${threadReady - clientReady}ms turn=${turnEnd - threadReady}ms total=${turnEnd - dispatchStart}ms`
    );
    return delivered(result);
  } catch (err) {
    if (classifyFailure(err) === "cancelled") {
      // An intended stop, so the failure count is left alone. The
      // interrupt may not have reached a wedged Codex, so the next
      // dispatch starts on a fresh process.
      forceRestart();
    } else {
      // The turn can throw after Codex committed its reply to the
      // rollout. The last attempt's view holds that attempt's turn and
      // nothing older, so a reply found there is this turn's.
      const recovered = lastAttempt.rollout?.completedReply() ?? null;
      if (recovered !== null) {
        logger.info(
          `[recover] dispatch catch absorbed throw (chain ${env.chainId}); rollout has this turn's reply len=${recovered.length}, delivering instead of blocker`
        );
        writeSuppressCodexToast(workspacePath);
        return delivered(recovered);
      }
      noteFailure(record, err instanceof Error ? err.message : String(err));
    }
    clearProcessingFlag(workspacePath);
    clearInFlightFlag(workspacePath);
    throw err;
  }
}

/** Run the turn, and when the context window is full, compact and run
 * it once more on the same thread and session. A compaction is a
 * repair, never a reset. */
async function runTurnWithCompactRetry(
  deps: DispatchDeps,
  client: AppServerClient,
  threadId: string,
  env: Envelope,
  openAttemptRollout: () => TurnRollout
): Promise<string> {
  const { workspacePath, wsHash, logger } = deps;
  // The envelope's own wait mode wins, and one without it takes the
  // sticky flag. Read once, so the mode holds for the whole turn.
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
    return await runTurnOnce({ ...opts, rollout: openAttemptRollout() });
  } catch (err) {
    if (classifyFailure(err) !== "compact") throw err;
    const msg = err instanceof Error ? err.message : String(err);
    logger.info(`turn hit context limit (${msg}); running thread/compact/start`);
    try {
      // The busy check reads the in-flight flag by age, and a
      // compaction can run for minutes after a long first attempt.
      writeInFlightFlag(workspacePath);
      // Waits for the compaction turn itself. The request answers at
      // once, and a retry sent before Codex finishes is refused.
      await runCompactTurn(client, threadId, workspacePath);
    } catch (cerr) {
      const cmsg = cerr instanceof Error ? cerr.message : String(cerr);
      logger.error(`compact failed: ${cmsg}`);
      // A cancel has to surface as one. Any other compaction failure
      // gives way to the turn's own error, which says more.
      throw classifyFailure(cerr) === "cancelled" ? cerr : err;
    }
    logger.info(`compact complete; retrying turn on same thread`);
    writeInFlightFlag(workspacePath);
    return await runTurnOnce({ ...opts, rollout: openAttemptRollout() });
  }
}
