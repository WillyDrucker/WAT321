import type { AppServerClient } from "../appServer/appServerClient";
import type { EpicHandshakeLogger } from "../epicHandshakeLogger";
import { freshenCodexCatalog } from "../codexSettings/codexCatalogRefresh";
import { classifyFailure } from "../codexTurn/failureClassifier";
import { isKnownCodexModel } from "../../shared/providers/codex/models";
import { readRolloutModelSlug } from "./rolloutModel";
import { findRolloutPath } from "./rolloutFiles";
import {
  noteFailure,
  rotateThreadRecord,
  spawnFreshThread,
} from "./threadLifecycle";
import {
  clearBridgeErrorState,
  loadBridgeThreadRecord,
  type BridgeThreadRecord,
} from "./threadRecord";

/**
 * Gets the bridge thread ready for a turn: rescue a session whose model
 * became known again, rotate one that keeps failing, then start a fresh
 * thread or resume the stored one behind a model check.
 */

/** Failures in a row before the session is given up on and rotated.
 * Enough to ride out a passing failure, too few to keep a stuck thread. */
const MAX_CONSECUTIVE_FAILURES = 3;

interface ReadyThread {
  threadId: string;
  record: BridgeThreadRecord;
}

/** The pre-flight check's wording for a model the installed Codex
 * cannot run. The matcher below reads it back from the record, so the
 * two share this phrase. */
const PREFLIGHT_UNKNOWN_MODEL = "does not recognize";

/** Wordings that mean a thread failed because its model was unknown:
 * the pre-flight check's own, in the forms earlier builds stored it,
 * and the answers the API gives. */
const MODEL_UNKNOWN_PHRASES = [
  PREFLIGHT_UNKNOWN_MODEL,
  "doesn't recognize",
  "is not in your installed codex",
  "does not exist",
  "model not available",
  "model not found",
  "do not have access to",
];

function isModelUnknownError(lastError: string | null | undefined): boolean {
  if (!lastError) return false;
  const lower = lastError.toLowerCase();
  return MODEL_UNKNOWN_PHRASES.some((phrase) => lower.includes(phrase));
}

export async function ensureReadyThread(args: {
  client: AppServerClient;
  workspacePath: string;
  logger: EpicHandshakeLogger;
}): Promise<ReadyThread> {
  const { client, workspacePath, logger } = args;
  let record = loadBridgeThreadRecord(workspacePath);

  // A slug the last answer does not list gets one fresh ask per turn
  // before it counts as unknown: the answer can predate a model OpenAI
  // has just enabled for the account.
  let askedAgain = false;
  const isListed = async (slug: string): Promise<boolean> => {
    if (isKnownCodexModel(slug)) return true;
    if (askedAgain) return false;
    askedAgain = true;
    await freshenCodexCatalog(client, logger, { force: true });
    return isKnownCodexModel(slug);
  };

  // Rescue comes before the rotation below, so a session at the failure
  // limit still resumes once Codex lists its model again.
  if (
    record.threadId !== null &&
    (record.consecutiveFailures ?? 0) > 0 &&
    isModelUnknownError(record.lastError)
  ) {
    const rolloutPath = findRolloutPath(record.threadId);
    const storedSlug = rolloutPath ? readRolloutModelSlug(rolloutPath) : null;
    if (storedSlug !== null && (await isListed(storedSlug))) {
      logger.info(
        `[auto-recover] session S${record.sessionCounter} stored model "${storedSlug}" is now recognized; clearing ${record.consecutiveFailures} prior failure(s) and resuming`
      );
      record = clearBridgeErrorState(workspacePath);
    }
  }

  // A thread that keeps failing is stuck in a way nothing here can name.
  if (
    record.threadId !== null &&
    (record.consecutiveFailures ?? 0) >= MAX_CONSECUTIVE_FAILURES
  ) {
    logger.error(
      `thread ${record.threadId} hit ${MAX_CONSECUTIVE_FAILURES} consecutive failures; rotating`
    );
    record = rotateThreadRecord(record, workspacePath);
  }

  let threadId = record.threadId;
  if (threadId === null) {
    // No model check: a fresh thread is born on the model the running
    // app-server itself recommends.
    const spawned = await spawnFreshThread({
      client,
      record,
      workspacePath,
      logger,
    });
    return { threadId: spawned.threadId, record: spawned.record };
  }

  // Every `thread/resume` ships the rollout's stored model, and one the
  // app-server does not list fails the next turn. The check passes
  // while no catalog has answered, so an unreachable Codex never blocks
  // a dispatch.
  const rolloutPath = findRolloutPath(threadId);
  const storedSlug = rolloutPath ? readRolloutModelSlug(rolloutPath) : null;
  if (storedSlug !== null && !(await isListed(storedSlug))) {
    const msg = `Codex session S${record.sessionCounter} stores a model slug "${storedSlug}" that the installed Codex ${PREFLIGHT_UNKNOWN_MODEL}. The Repair Sessions option in the bridge menu can rewrite the slug, or Reset Codex Session rolls to a fresh thread.`;
    logger.warn(`[preflight] ${msg}`);
    noteFailure(record, msg);
    throw new Error(msg);
  }
  try {
    await client.sendRequest("thread/resume", { threadId });
  } catch (err) {
    const cls = classifyFailure(err);
    const msg = err instanceof Error ? err.message : String(err);
    if (cls !== "rotate") {
      noteFailure(record, msg);
      throw err;
    }
    logger.error(`resume failed (${msg}); thread unrecoverable, rotating`);
    record = rotateThreadRecord(record, workspacePath);
    const spawned = await spawnFreshThread({
      client,
      record,
      workspacePath,
      logger,
    });
    threadId = spawned.threadId;
    record = spawned.record;
  }
  return { threadId, record };
}
