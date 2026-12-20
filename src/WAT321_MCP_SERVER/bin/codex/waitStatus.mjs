import { randomUUID } from "node:crypto";
import {
  closeSync,
  existsSync,
  openSync,
  readFileSync,
  renameSync,
  statSync,
  unlinkSync,
  writeSync,
} from "node:fs";
import { hostname } from "node:os";
import { join } from "node:path";
import { writeFileAtomic } from "../atomicWrite.mjs";
import {
  INBOX_CODEX_DIR,
  WAIT_STATUS_PATH,
  WORKSPACE_HASH,
} from "../epicHandshakePaths.mjs";
import { textResult } from "../mcpResults.mjs";
import { codexProgressAt } from "../turnHeartbeat.mjs";
import { ADAPTIVE_STALE_MS } from "./waitTimings.mjs";

/**
 * The wait-status sidecar, the workspace's claim on its one blocking
 * Codex wait, taken before the prompt is written and cleared as the wait
 * ends. The guard refuses a prompt while a live wait holds it, and the
 * drains leave that wait's reply to it. Mirror pair with
 * `src/WAT321_EPIC_HANDSHAKE/codexTurn/waitStatus.ts`, which reads it.
 */

const HOST = hostname();

/** Past its own budget by this much, a wait's sidecar was left by a
 * server that died mid-wait. Mirrors `STALE_SLACK_MS` in `waitStatus.ts`. */
const STALE_SLACK_MS = 10_000;

/** A sidecar is written right after its exclusive open, so one that
 * does not parse yet is being written. One that stays unreadable this
 * long was left by a crash between the two. */
const UNWRITTEN_SIDECAR_MS = 5_000;

/** How long a sidecar from an older runtime, which names no process,
 * keeps a fresh reply for its wait. A live wait takes its reply within a
 * poll tick. Mirrors `UNSTAMPED_HOLD_MS` in `waitStatus.ts`. */
const UNSTAMPED_HOLD_MS = 5_000;

function isPidAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err?.code === "EPERM";
  }
}

/** The sidecar at `path` and its file time, with `status` null while
 * the file does not parse. Null with no file. */
function readSidecar(path) {
  let mtimeMs;
  try {
    mtimeMs = statSync(path).mtimeMs;
  } catch {
    return null;
  }
  try {
    const status = JSON.parse(readFileSync(path, "utf8"));
    return { status: typeof status === "object" && status !== null ? status : null, mtimeMs };
  } catch {
    return { status: null, mtimeMs };
  }
}

/** A sidecar this runtime wrote names its server process. */
function isStamped(status) {
  return typeof status.pid === "number" && typeof status.host === "string";
}

/** True while a stamped sidecar's wait runs: its budget has not run out
 * and its server is alive, which only this machine can tell. */
function stampedWaitRuns(status) {
  if (typeof status.startedAt !== "number" || typeof status.timeoutSec !== "number") return false;
  if (Date.now() - status.startedAt > status.timeoutSec * 1000 + STALE_SLACK_MS) return false;
  return status.host !== HOST || isPidAlive(status.pid);
}

/** When the wait a sidecar names still runs, the time it started, else
 * null. A sidecar from an older runtime names no process, and is judged
 * as that runtime judged it: its prompt is still queued or running and
 * the turn ahead of it has not gone quiet. */
function liveWaitStartedAt(sidecar) {
  if (sidecar === null) return null;
  const { status, mtimeMs } = sidecar;
  if (status === null) return Date.now() - mtimeMs < UNWRITTEN_SIDECAR_MS ? mtimeMs : null;
  const { envelopeId, startedAt } = status;
  if (typeof envelopeId !== "string" || typeof startedAt !== "number") return null;
  if (isStamped(status)) return stampedWaitRuns(status) ? startedAt : null;
  if (!existsSync(join(INBOX_CODEX_DIR, `${envelopeId}.md`))) return null;
  const aliveAt = Math.max(startedAt, codexProgressAt(envelopeId, WORKSPACE_HASH));
  return Date.now() - aliveAt < ADAPTIVE_STALE_MS ? startedAt : null;
}

/** Creates the sidecar with an exclusive open: "created", "exists", or
 * "failed" when the folder refused it. Constraint: the text goes through
 * the descriptor open returned, so no other session writes in between. */
function createSidecar(text) {
  let fd;
  try {
    fd = openSync(WAIT_STATUS_PATH, "wx");
  } catch (err) {
    return err?.code === "EEXIST" ? "exists" : "failed";
  }
  try {
    writeSync(fd, text);
  } catch {
    // an unwritten sidecar holds until it reads as left by a crash
  } finally {
    closeSync(fd);
  }
  return "created";
}

/** Moves an ended sidecar to a name only this call uses before it goes,
 * so of the sessions that judged it ended one removes it. One found live
 * once moved was taken by a session that got there first. It goes back,
 * and its start time is returned. Null when it was removed or gone. */
function clearEndedSidecar() {
  const aside = `${WAIT_STATUS_PATH}.${randomUUID()}`;
  try {
    renameSync(WAIT_STATUS_PATH, aside);
  } catch {
    return null;
  }
  const startedAt = liveWaitStartedAt(readSidecar(aside));
  try {
    if (startedAt === null) unlinkSync(aside);
    else renameSync(aside, WAIT_STATUS_PATH);
  } catch {
    // best-effort
  }
  return startedAt;
}

function busyResult(startedAt) {
  const elapsedSec = Math.max(0, Math.round((Date.now() - startedAt) / 1000));
  return textResult(
    `A Codex dispatch is already in flight on this workspace (started ${elapsedSec}s ago), so nothing was sent. ` +
      "Codex runs one turn at a time, and a second dispatch only queues behind the first without replacing or speeding it up. " +
      "Wait for that turn to finish before sending another. Its reply returns to the call that is waiting on it, or lands in `wat321_bridge()` once that wait has ended."
  );
}

/** Takes the sidecar for a new wait before its prompt is written, so two
 * sessions cannot both pass the guard. Null once this wait holds it,
 * else the reply that refuses the dispatch. A sidecar whose wait ended
 * is replaced, and one that would not move is written over. */
export function takeWaitStatus(envelopeId, timeoutSec, mode) {
  const text = JSON.stringify({
    envelopeId,
    workspaceHash: WORKSPACE_HASH,
    target: "codex",
    timeoutSec,
    startedAt: Date.now(),
    mode,
    pid: process.pid,
    host: HOST,
  });
  for (let attempt = 0; attempt < 3; attempt++) {
    if (createSidecar(text) !== "exists") return null;
    const startedAt = liveWaitStartedAt(readSidecar(WAIT_STATUS_PATH)) ?? clearEndedSidecar();
    if (startedAt !== null) return busyResult(startedAt);
  }
  try {
    writeFileAtomic(WAIT_STATUS_PATH, text);
  } catch {
    // best-effort
  }
  return null;
}

/** Removes the sidecar while it is still this wait's. No other session
 * can replace it while this wait runs, so the read and the removal see
 * the same file. */
export function clearWaitStatus(envelopeId) {
  try {
    if (readSidecar(WAIT_STATUS_PATH)?.status?.envelopeId === envelopeId) {
      unlinkSync(WAIT_STATUS_PATH);
    }
  } catch {
    // best-effort
  }
}

/** The reply that refuses a dispatch while a wait is in flight on this
 * workspace, else null. For a fire-and-forget dispatch, which takes no
 * sidecar of its own. */
export function inFlightNudge() {
  const startedAt = liveWaitStartedAt(readSidecar(WAIT_STATUS_PATH));
  return startedAt === null ? null : busyResult(startedAt);
}

/** The rule every reader of the reply inbox shares: a reply is left for
 * the wait in flight for it while the sidecar names its prompt and that
 * wait runs. A sidecar from an older runtime names no process, so its
 * wait keeps only a reply younger than a few seconds, as that runtime
 * did. Read once per scan. Mirrors `readReplyHold` in `waitStatus.ts`. */
export function readReplyHold() {
  const status = readSidecar(WAIT_STATUS_PATH)?.status ?? null;
  return (dispatchId, replyMtimeMs) => {
    if (status === null || dispatchId === null || status.envelopeId !== dispatchId) return false;
    return isStamped(status)
      ? stampedWaitRuns(status)
      : Date.now() - replyMtimeMs < UNSTAMPED_HOLD_MS;
  };
}
