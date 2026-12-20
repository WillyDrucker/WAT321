import type { AppServerClient } from "../appServer/appServerClient";
import { freshenCodexCatalog } from "../codexSettings/codexCatalogRefresh";
import { codexLiveRecommendedPin, type CodexSessionPin } from "../codexSettings/codexSessionSettings";
import { serviceTierFor } from "../codexSettings/codexSessionSpeed";
import type { ThreadStartParams } from "../appServer/protocol";
import { bridgeThreadDisplayName, nextCollisionFreeCounter } from "./threadNaming";
import {
  type BridgeThreadRecord,
  loadBridgeThreadRecord,
  saveBridgeThreadRecord,
} from "./threadRecord";
import type { EpicHandshakeLogger } from "../epicHandshakeLogger";

/**
 * What a dispatch does to the bridge thread record: start a fresh
 * Codex thread, rotate away from one that is gone or stuck, and keep
 * the count of consecutive failures that triggers a rotation. The
 * user's own actions on the record (reset, clear error) live in
 * `threadRecord.ts`.
 */

interface ThreadStartResult {
  thread: { id: string; path: string | null; ephemeral: boolean };
}

/** Start a Codex thread under the next free S<N> name and save its id.
 * Returns the id with the updated record. */
export async function spawnFreshThread(opts: {
  client: AppServerClient;
  record: BridgeThreadRecord;
  workspacePath: string;
  logger: EpicHandshakeLogger;
}): Promise<{ threadId: string; record: BridgeThreadRecord }> {
  const counter = nextCollisionFreeCounter(opts.workspacePath);
  // The thread is created at the widest sandbox because every turn
  // names its own: the user can tighten one turn and loosen the next
  // with no thread reset. Approval stays `never`, since the bridge has
  // no way to relay an approval prompt mid-turn.
  const sandbox = "danger-full-access";
  const approvalPolicy = "never";

  // A session is born on what this Codex recommends now, unless the
  // user picked a model before the first prompt. An effort picked alone
  // is kept when the recommended model offers it. The pin goes on the
  // wire and on the record: the wire value sets the rollout header, and
  // the record is what survives a restart. The recommendation is asked
  // for first, because the session keeps it for life. With no live
  // answer the session is born on no model and Codex chooses.
  const storedModel = opts.record.model;
  const hasPin = typeof storedModel === "string" && storedModel.length > 0;
  if (!hasPin) await freshenCodexCatalog(opts.client, opts.logger);
  const pinned: CodexSessionPin = hasPin
    ? { model: storedModel, effort: opts.record.effort ?? null }
    : codexLiveRecommendedPin(opts.record.effort);

  // The speed tier is always named, standard included. Left out, Codex
  // takes the tier from `config.toml`.
  const serviceTier = serviceTierFor(pinned.model, opts.record.serviceTier);

  opts.logger.info(
    `[thread] starting S${counter} sandbox=${sandbox} approvalPolicy=${approvalPolicy} model=${pinned.model ?? "(codex default)"} effort=${pinned.effort ?? "(inherit)"} tier=${serviceTier}`
  );
  // `model` is sent only when known, so Codex resolves it otherwise.
  // Effort is absent because `thread/start` accepts the key and
  // ignores it. It rides `turn/start` alone.
  const threadStartParams: ThreadStartParams = {
    cwd: opts.workspacePath,
    approvalPolicy,
    sandbox,
    sessionStartSource: "startup",
    serviceTier,
    ...(pinned.model !== null ? { model: pinned.model } : {}),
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
    model: pinned.model,
    // Born on no model, the session keeps the effort the user picked
    // for the recommendation it takes once the catalog answers.
    effort: pinned.model !== null ? pinned.effort : opts.record.effort ?? null,
    pinResolved: true,
  };
  saveBridgeThreadRecord(updated);
  try {
    await opts.client.sendRequest("thread/name/set", {
      threadId,
      name: bridgeThreadDisplayName(opts.workspacePath, counter),
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    opts.logger.warn(`thread/name/set failed: ${msg}`);
  }
  return { threadId, record: updated };
}

/** Drop the thread id so the next dispatch starts a fresh thread. The
 * counter is set to the number that spawn will pick, so the menu shows
 * the session the user is about to get.
 *
 * The pinned model, effort, and speed survive. A rotation is
 * involuntary, and quietly moving the user off the model they chose
 * would be the worse surprise. Only a reset or a delete, which the user
 * asks for, returns to Codex's recommendation. */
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

/** The record as it is on disk now, while it still points at the thread
 * `record` ran on, else null. A turn holds its record for as long as it
 * runs, and writing that copy back would undo whatever changed
 * meanwhile, a reset included. */
function currentRecordFor(record: BridgeThreadRecord): BridgeThreadRecord | null {
  const current = loadBridgeThreadRecord(record.workspacePath);
  return current.threadId === record.threadId ? current : null;
}

/** A turn succeeded: clear the failure count and stamp the time. */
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

/** A turn failed: raise the failure count and keep the message. */
export function noteFailure(record: BridgeThreadRecord, message: string): void {
  const current = currentRecordFor(record);
  if (current === null) return;
  saveBridgeThreadRecord({
    ...current,
    consecutiveFailures: (current.consecutiveFailures ?? 0) + 1,
    lastError: message.slice(0, 500),
  });
}
