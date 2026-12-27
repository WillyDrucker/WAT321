import { errorText } from "../../engine/errorText";
import type { AppServerClient } from "../appServer/appServerClient";
import type { EpicHandshakeLogger } from "../epicHandshakeLogger";
import { freshModelListOf } from "../codexSettings/codexCatalogRefresh";
import { classifyFailure } from "../codexTurn/failureClassifier";
import { isKnownCodexModel } from "../../shared/providers/codex/models";
import { readSessionHeader } from "../../shared/codexSessions/sessionHeader";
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
 * Gets the bridge's session ready for a prompt: goes on with the one there is, or starts one when it's gone
 * or keeps failing. Before that it looks whether this Codex can run the session's model.
 */

/** Enough to get over a passing fault. */
const MAX_CONSECUTIVE_FAILURES = 3;

interface ReadyThread {
  threadId: string;
  record: BridgeThreadRecord;
}

/** In the message below, and read back from the record. */
const PREFLIGHT_UNKNOWN_MODEL = "does not recognize";

/** How a failure says that the model was unknown, in our own words, those of older versions and the
 * provider's. */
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

  // The list at hand is good enough for a yes. For a no Codex is asked again, since a model may have come a
  // moment ago. Without an answer nothing is refused.
  let ownList: ReturnType<typeof freshModelListOf> | null = null;
  const isRunnable = async (slug: string): Promise<boolean> => {
    if (isKnownCodexModel(slug)) return true;
    ownList ??= freshModelListOf(client, logger, { force: true });
    const list = await ownList;
    return list === null || list.entries.some((entry) => entry.slug === slug);
  };

  // Before the count, so a session that failed too often goes on once Codex knows its model again.
  if (
    record.threadId !== null &&
    record.consecutiveFailures > 0 &&
    isModelUnknownError(record.lastError)
  ) {
    const rolloutPath = findRolloutPath(record.threadId);
    const storedSlug = rolloutPath ? (readSessionHeader(rolloutPath)?.model ?? null) : null;
    if (storedSlug !== null && (await isRunnable(storedSlug))) {
      logger.info(
        `[auto-recover] session S${record.sessionCounter} stored model "${storedSlug}" is now recognized; clearing ${record.consecutiveFailures} prior failure(s) and resuming`
      );
      record = clearBridgeErrorState(workspacePath);
    }
  }

  if (
    record.threadId !== null &&
    record.consecutiveFailures >= MAX_CONSECUTIVE_FAILURES
  ) {
    logger.error(
      `thread ${record.threadId} hit ${MAX_CONSECUTIVE_FAILURES} consecutive failures; rotating`
    );
    record = rotateThreadRecord(record, workspacePath);
  }

  let threadId = record.threadId;
  if (threadId === null) {
    const spawned = await spawnFreshThread({
      client,
      record,
      workspacePath,
      logger,
    });
    return { threadId: spawned.threadId, record: spawned.record };
  }

  // Codex resumes with the model in the session's file, and would only say that it failed.
  const rolloutPath = findRolloutPath(threadId);
  const storedSlug = rolloutPath ? (readSessionHeader(rolloutPath)?.model ?? null) : null;
  if (storedSlug !== null && !(await isRunnable(storedSlug))) {
    const msg = `Codex session S${record.sessionCounter} stores a model slug "${storedSlug}" that the installed Codex ${PREFLIGHT_UNKNOWN_MODEL}. The Repair Sessions option in the bridge menu can rewrite the slug, or Reset Codex Session rolls to a fresh thread.`;
    logger.warn(`[preflight] ${msg}`);
    noteFailure(record, msg);
    throw new Error(msg);
  }
  try {
    await client.sendRequest("thread/resume", { threadId });
  } catch (err) {
    const cls = classifyFailure(err);
    const msg = errorText(err);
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
