import { errorText } from "../../engine/errorText";
import type { Envelope } from "../../engine/mailbox/envelope";
import { workspaceHash } from "../../engine/workspaceHash";
import { pickedWaitMode } from "../../shared/bridge/bridgeFlags";
import type { AppServerClient } from "../appServer/appServerClient";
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
  writeSuppressCodexToast,
} from "./turnFlags";
import { openTurnRollout, type TurnRollout } from "./turnRollout";
import { runTurnOnce } from "./turnRunner";

/**
 * Takes one prompt through Codex: gets the session ready, runs the turn, and once more after a compaction or
 * in a new session when that's what the failure calls for.
 */

interface DispatchDeps {
  workspacePath: string;
  logger: EpicHandshakeLogger;
  ensureClient: () => Promise<AppServerClient>;
  forceRestart: () => void;
}

/** The answer, or it throws when the turn failed and left none in the session's file either. */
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

  // One for each try, so an answer of the try before is never taken for this one's.
  const lastAttempt: { rollout: TurnRollout | null } = { rollout: null };
  const openAttemptRollout = (): TurnRollout => {
    const attemptThread = threadId;
    const rollout = openTurnRollout(() => findRolloutPath(attemptThread));
    lastAttempt.rollout = rollout;
    return rollout;
  };

  const delivered = (text: string): string => {
    noteSuccess(record);
    clearProcessingFlag(workspacePath);
    clearInFlightFlag(workspacePath);
    return text;
  };

  try {
    writeInFlightFlag(workspacePath);
    let result: string;
    try {
      result = await runTurnWithCompactRetry(deps, client, threadId, env, openAttemptRollout);
    } catch (err) {
      // Codex can resume a session from memory although its file is gone, and then only the turn finds out.
      if (classifyFailure(err) !== "rotate") throw err;
      const msg = errorText(err);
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
      // The user wanted this, so it's no failure. Codex may hang and not have heard of it, so the next prompt
      // gets a new one.
      forceRestart();
    } else {
      // Codex can have finished and the connection broken before it said so.
      const recovered = lastAttempt.rollout?.completedReply() ?? null;
      if (recovered !== null) {
        logger.info(
          `[recover] turn ${env.id} threw, but its reply is in the rollout (${recovered.length} characters), so that one is delivered`
        );
        writeSuppressCodexToast(workspacePath);
        return delivered(recovered);
      }
      noteFailure(record, errorText(err));
    }
    clearProcessingFlag(workspacePath);
    clearInFlightFlag(workspacePath);
    throw err;
  }
}

/** A full session is compacted and asked again. It stays the same session. */
async function runTurnWithCompactRetry(
  deps: DispatchDeps,
  client: AppServerClient,
  threadId: string,
  env: Envelope,
  openAttemptRollout: () => TurnRollout
): Promise<string> {
  const { workspacePath, logger } = deps;
  // The prompt's own way of waiting counts, and holds for the whole turn.
  const waitMode = env.waitMode ?? pickedWaitMode(workspaceHash(workspacePath));
  const opts = {
    client,
    threadId,
    env,
    workspacePath,
    wsHash: workspaceHash(workspacePath),
    logger,
    waitMode,
  };
  try {
    return await runTurnOnce({ ...opts, rollout: openAttemptRollout() });
  } catch (err) {
    if (classifyFailure(err) !== "compact") throw err;
    const msg = errorText(err);
    logger.info(`turn hit context limit (${msg}); running thread/compact/start`);
    try {
      // The flag that says busy counts as left behind when it's old.
      writeInFlightFlag(workspacePath);
      // The request is answered before the work is done, and a prompt before that is refused.
      await runCompactTurn(client, threadId, workspacePath);
    } catch (cerr) {
      const cmsg = errorText(cerr);
      logger.error(`compact failed: ${cmsg}`);
      // A cancel has to stay one. For anything else the turn's own failure says more.
      throw classifyFailure(cerr) === "cancelled" ? cerr : err;
    }
    logger.info(`compact complete; retrying turn on same thread`);
    writeInFlightFlag(workspacePath);
    return await runTurnOnce({ ...opts, rollout: openAttemptRollout() });
  }
}
