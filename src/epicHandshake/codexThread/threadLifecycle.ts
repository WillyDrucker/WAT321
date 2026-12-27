import { errorText } from "../../engine/errorText";
import type { AppServerClient } from "../appServer/appServerClient";
import { factsFrom } from "../../shared/providers/codex/models";
import { freshModelListOf } from "../codexSettings/codexCatalogRefresh";
import { modelListOf } from "../codexSettings/codexModelList";
import { resolvePin } from "../codexSettings/codexSessionPin";
import type { ThreadStartParams } from "../appServer/protocol";
import { bridgeThreadDisplayName, nextCollisionFreeCounter } from "./threadNaming";
import {
  type BridgeThreadRecord,
  loadBridgeThreadRecord,
  saveBridgeThreadRecord,
} from "./threadRecord";
import type { EpicHandshakeLogger } from "../epicHandshakeLogger";

/**
 * What a prompt does to the record of the bridge's session: start one, let go of one that's gone or stuck,
 * and count the failures. What the user does is in `threadRecord.ts`.
 */

interface ThreadStartResult {
  thread: { id: string; path: string | null; ephemeral: boolean };
}

export async function spawnFreshThread(opts: {
  client: AppServerClient;
  record: BridgeThreadRecord;
  workspacePath: string;
  logger: EpicHandshakeLogger;
}): Promise<{ threadId: string; record: BridgeThreadRecord }> {
  const counter = nextCollisionFreeCounter(opts.workspacePath);
  // The widest there is, since every turn names its own and can only narrow it. Nobody could answer a
  // question in the middle of a turn.
  const sandbox = "danger-full-access";
  const approvalPolicy = "never";

  // A session keeps the model it starts on. Without a pick this Codex is asked what it recommends now, and
  // when it doesn't say, it chooses.
  const list =
    opts.record.model === null
      ? await freshModelListOf(opts.client, opts.logger)
      : modelListOf(opts.client);
  const pin = resolvePin(opts.record, factsFrom(list));

  opts.logger.info(
    `[thread] starting S${counter} sandbox=${sandbox} approvalPolicy=${approvalPolicy} model=${pin.model ?? "(codex default)"} effort=${pin.effort ?? "(inherit)"} tier=${pin.serviceTier}`
  );
  // The effort isn't in here. Codex would take it and ignore it, so each turn names it.
  const threadStartParams: ThreadStartParams = {
    cwd: opts.workspacePath,
    approvalPolicy,
    sandbox,
    sessionStartSource: "startup",
    serviceTier: pin.serviceTier,
    ...(pin.model !== null ? { model: pin.model } : {}),
  };
  const started = (await opts.client.sendRequest(
    "thread/start",
    threadStartParams
  )) as ThreadStartResult;
  const threadId = started.thread.id;
  const updated: BridgeThreadRecord = {
    ...opts.record,
    threadId,
    sessionCounter: counter,
    consecutiveFailures: 0,
    lastError: null,
    model: pin.model,
    // With no model yet, the pick waits for the one it gets.
    effort: pin.model !== null ? pin.effort : opts.record.effort,
  };
  saveBridgeThreadRecord(updated);
  try {
    await opts.client.sendRequest("thread/name/set", {
      threadId,
      name: bridgeThreadDisplayName(opts.workspacePath, counter),
    });
  } catch (err) {
    const msg = errorText(err);
    opts.logger.warn(`thread/name/set failed: ${msg}`);
  }
  return { threadId, record: updated };
}

/** The next prompt starts a new session. What was picked stays, since the user didn't ask for this. A reset
 * and a delete drop it. */
export function rotateThreadRecord(
  record: BridgeThreadRecord,
  workspacePath: string
): BridgeThreadRecord {
  const next: BridgeThreadRecord = {
    ...record,
    threadId: null,
    sessionCounter: nextCollisionFreeCounter(workspacePath),
    lastResetAt: new Date().toISOString(),
    consecutiveFailures: 0,
    lastError: null,
  };
  saveBridgeThreadRecord(next);
  return next;
}

/** What's on record now, or null when that's another session by now. A turn can take hours, and saving what
 * it started with would undo what changed since. */
function currentRecordFor(record: BridgeThreadRecord): BridgeThreadRecord | null {
  const current = loadBridgeThreadRecord(record.workspacePath);
  return current.threadId === record.threadId ? current : null;
}

export function noteSuccess(record: BridgeThreadRecord): void {
  const current = currentRecordFor(record);
  if (current === null) return;
  saveBridgeThreadRecord({
    ...current,
    consecutiveFailures: 0,
    lastError: null,
    lastSuccessAt: new Date().toISOString(),
  });
}

export function noteFailure(record: BridgeThreadRecord, message: string): void {
  const current = currentRecordFor(record);
  if (current === null) return;
  saveBridgeThreadRecord({
    ...current,
    consecutiveFailures: current.consecutiveFailures + 1,
    lastError: message.slice(0, 500),
  });
}
