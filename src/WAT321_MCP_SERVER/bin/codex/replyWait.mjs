import { closeSync, existsSync, openSync, unlinkSync, writeSync } from "node:fs";
import { hostname } from "node:os";
import { join } from "node:path";
import {
  MIN_TIMEOUT_MS,
  requestedTimeoutSec,
  timeoutMsFor,
} from "../dispatchTimeout.mjs";
import { INBOX_CODEX_DIR, WORKSPACE_HASH } from "../epicHandshakePaths.mjs";
import { textResult } from "../mcpResults.mjs";
import { codexProgressAt } from "../turnHeartbeat.mjs";
import {
  consumeReplyAndFormat,
  findReplyEnvelope,
  restoreLateReplyFiles,
  withPreamble,
} from "./mailbox.mjs";
import { clearWaitStatus } from "./waitStatus.mjs";
import {
  ADAPTIVE_DEFAULT_CEILING_MS,
  ADAPTIVE_HARD_CEILING_MS,
  ADAPTIVE_STALE_MS,
  POLL_INTERVAL_MS,
} from "./waitTimings.mjs";

/**
 * The two blocking waits for a Codex reply, each clearing the wait-status
 * sidecar its dispatch took as it ends. Sync polls the inbox until
 * `timeout_sec`. Adaptive keeps waiting while the dispatcher shows the
 * turn alive and gives up once it goes quiet for a stale window. `late`
 * is what `claimLateReplies` returned for this call.
 */

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

/** Poll for the reply while `keepWaiting()` holds and the caller has not
 * cancelled. One more look after the wait ends catches a reply written
 * as it elapsed. */
async function pollForReply(id, signal, keepWaiting) {
  while (!signal?.aborted && keepWaiting()) {
    const reply = findReplyEnvelope(id);
    if (reply !== null) return reply;
    await sleep(POLL_INTERVAL_MS);
  }
  return signal?.aborted ? null : findReplyEnvelope(id);
}

/** A cancelled call's result reaches nobody. So the wait takes nothing:
 * the reply lands in the inbox like any late one, and the late replies
 * this call took for its preamble go back there. */
function cancelledWait(late) {
  restoreLateReplyFiles(late.found);
  return textResult("Wait cancelled. The Codex reply will land in the bridge inbox.");
}

/** Take a prompt back out of the inbox. It is claimed first, the way a
 * window's dispatcher claims one, so a window cannot start the prompt
 * while it is being removed. False when a window got there first.
 * Constraint: the claim's name and shape are the dispatcher's, from
 * `src/engine/fs/claimFile.ts`. */
function withdrawUnclaimed(promptPath) {
  const claimPath = `${promptPath}.claim`;
  let fd;
  try {
    fd = openSync(claimPath, "wx");
  } catch {
    return false;
  }
  try {
    writeSync(fd, JSON.stringify({ acquiredAt: Date.now(), pid: process.pid, host: hostname() }));
  } catch {
    // an empty claim still holds
  } finally {
    closeSync(fd);
  }
  for (const path of [promptPath, claimPath]) {
    try {
      unlinkSync(path);
    } catch {
      // best-effort
    }
  }
  return true;
}

/** Where a prompt stands when its wait ends unanswered. A prompt no
 * window claimed, with no Codex turn alive ahead of it, is withdrawn:
 * left in the inbox it would run whenever a window next opens. */
function settleUnanswered(id) {
  const promptPath = join(INBOX_CODEX_DIR, `${id}.md`);
  if (!existsSync(promptPath) || existsSync(`${promptPath}.claim`)) return "running";
  if (Date.now() - codexProgressAt(id, WORKSPACE_HASH) < ADAPTIVE_STALE_MS) return "queued";
  return withdrawUnclaimed(promptPath) ? "withdrawn" : "running";
}

const STILL_COMING =
  "Its reply will land in the bridge inbox, so check `wat321_bridge()` for it. Do not send the prompt again, since a second copy only queues behind the first and runs again.";

function unansweredMessage(state, waitedSec, runningDetail) {
  if (state === "withdrawn") {
    return `The bridge did not start the prompt within ${waitedSec}s, so it was withdrawn and nothing ran. Either this workspace is not open in VS Code with Epic Handshake enabled, or the bridge is stuck on another turn, which Restart Epic Handshake Bridge in the status bar clears. Send the prompt again after that.`;
  }
  if (state === "queued") {
    return `No reply from Codex within ${waitedSec}s. The prompt is queued behind another Codex turn on this workspace and runs when that turn ends. ${STILL_COMING}`;
  }
  return runningDetail;
}

/** How long a blocking wait runs, which the sidecar declares: the
 * caller's `timeout_sec` raised to the floor for a sync wait, or the
 * adaptive ceiling capped by the hard ceiling. */
export function waitBudgetMs(args, waitMode) {
  if (waitMode !== "adaptive") return timeoutMsFor(requestedTimeoutSec(args));
  const requestedCeilingMs =
    typeof args?.timeout_sec === "number" && Number.isFinite(args.timeout_sec)
      ? Math.max(MIN_TIMEOUT_MS, args.timeout_sec * 1000)
      : ADAPTIVE_DEFAULT_CEILING_MS;
  return Math.min(requestedCeilingMs, ADAPTIVE_HARD_CEILING_MS);
}

export async function runSyncWait({ id, budgetMs: timeoutMs, late, signal }) {
  try {
    const startedAt = Date.now();
    const reply = await pollForReply(id, signal, () => Date.now() - startedAt < timeoutMs);
    if (reply !== null) return consumeReplyAndFormat(reply, late.preamble);
    if (signal?.aborted) return cancelledWait(late);

    const waitedSec = Math.round(timeoutMs / 1000);
    const message = unansweredMessage(
      settleUnanswered(id),
      waitedSec,
      `No reply from Codex within ${waitedSec}s. The turn is still running. ${STILL_COMING}`
    );
    return textResult(withPreamble(late.preamble, message));
  } finally {
    clearWaitStatus(id);
  }
}

function ceilingLabel(ceilingMs) {
  return ceilingMs >= 60_000
    ? `${Math.round(ceilingMs / 60_000)}-minute`
    : `${Math.round(ceilingMs / 1000)}-second`;
}

export async function runAdaptiveWait({ id, budgetMs: ceilingMs, late, signal }) {
  try {
    const startedAt = Date.now();
    // The dispatcher gets one stale window from the start to take the
    // prompt and stamp its first heartbeat.
    let aliveAt = startedAt;
    const reply = await pollForReply(id, signal, () => {
      aliveAt = Math.max(aliveAt, codexProgressAt(id, WORKSPACE_HASH));
      const now = Date.now();
      return now - startedAt < ceilingMs && now - aliveAt < ADAPTIVE_STALE_MS;
    });
    if (reply !== null) return consumeReplyAndFormat(reply, late.preamble);
    if (signal?.aborted) return cancelledWait(late);

    // A ceiling shorter than the stale window can pass before any window
    // took the prompt, so both exits ask where the prompt stands.
    const now = Date.now();
    const hitCeiling = now - startedAt >= ceilingMs;
    const waitedSec = Math.round((hitCeiling ? ceilingMs : now - aliveAt) / 1000);
    const runningDetail = hitCeiling
      ? `Adaptive wait hit its ${ceilingLabel(ceilingMs)} ceiling for dispatch ${id} while Codex was still working on it. ${STILL_COMING}`
      : `Adaptive wait aborted for dispatch ${id} - no heartbeat from the bridge dispatcher for ${waitedSec}s (threshold ${Math.round(ADAPTIVE_STALE_MS / 1000)}s). Codex may have hung or the dispatcher may have died, so check the WAT321: Epic Handshake output channel for detail. If Codex finishes after this, the reply will land in the bridge inbox and is retrievable via \`wat321_bridge()\`.`;
    const message = unansweredMessage(settleUnanswered(id), waitedSec, runningDetail);
    return textResult(withPreamble(late.preamble, message));
  } finally {
    clearWaitStatus(id);
  }
}
