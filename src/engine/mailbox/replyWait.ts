import { closeSync, existsSync, mkdirSync, openSync, statSync, writeSync } from "node:fs";
import { hostname } from "node:os";
import { dirname, join } from "node:path";
import type { BridgeWaitInfo } from "../bridgeTypes";
import { alone } from "../fs/exclusive";
import { removeFile } from "../fs/remove";
import { numberIn, readJsonObject, textIn } from "../json";
import { isPidAlive } from "../pidLiveness";
import { EPIC_HANDSHAKE_DIR } from "../wat321Paths";
import { mailFolders } from "./mailFolders";

/**
 * The call that waits for Codex, on disk for as long as it does. Codex runs one turn at a time, so a
 * workspace has one such wait at the most. The bridge's server takes it before it sends a prompt, and
 * every reader of the replies leaves that wait's own reply to it.
 */

export interface ReplyWait extends BridgeWaitInfo {
  promptId: string;
  startedAt: number;
  /** The server that waits. Older versions didn't write it down. */
  server: { pid: number; host: string } | null;
}

/** An adaptive wait goes on for as long as Codex shows signs of life, but no longer than this. The turn itself
 * ends at the same time, so neither side gives up on the other. */
export const LONGEST_ADAPTIVE_WAIT_MS = 30 * 60_000;

const HOST = hostname();
/** A wait still there this long after its time was up belongs to a server that died. */
const OVERDUE_MS = 10_000;
/** The file is written the moment it's made, so one still empty after this was left by a crash. */
const UNWRITTEN_MS = 5_000;
/** A wait takes its reply at its next look. An older version's keeps its own for this long. */
const LOOK_MS = 5_000;

/** Windows can hold a file for a moment longer, such as for its virus scan. */
const TAKE_LIMIT_MS = 2_000;
const TAKE_PAUSE_MS = 20;

function waitPath(workspaceId: string): string {
  return join(EPIC_HANDSHAKE_DIR, `wait-status.${workspaceId}.json`);
}

function readWait(workspaceId: string): ReplyWait | null {
  const file = readJsonObject(waitPath(workspaceId));
  const promptId = textIn(file, "envelopeId");
  const startedAt = numberIn(file, "startedAt");
  const timeoutSec = numberIn(file, "timeoutSec");
  if (promptId === null || startedAt === null || timeoutSec === null) return null;
  const pid = numberIn(file, "pid");
  const host = textIn(file, "host");
  return {
    promptId,
    startedAt,
    timeoutSec,
    mode: file?.mode === "adaptive" ? "adaptive" : "sync",
    server: pid === null || host === null ? null : { pid, host },
  };
}

/** The wait that's still going on, or null. */
export function runningWait(workspaceId: string): ReplyWait | null {
  const wait = readWait(workspaceId);
  return wait !== null && goesOn(wait, workspaceId) ? wait : null;
}

function goesOn({ startedAt, timeoutSec, server, promptId }: ReplyWait, workspaceId: string): boolean {
  if (Date.now() - startedAt > timeoutSec * 1000 + OVERDUE_MS) return false;
  // Without a name for its server, the prompt it waits for is all there is to go by.
  if (server === null) return existsSync(join(mailFolders("codex", workspaceId).prompts, `${promptId}.md`));
  return server.host !== HOST || isPidAlive(server.pid);
}

/** Says of a reply whether a wait is about to take it. */
export function awaitedReplies(workspaceId: string): (promptId: string | undefined, arrivedAt: number) => boolean {
  const wait = readWait(workspaceId);
  if (wait === null) return () => false;
  const isRunning = goesOn(wait, workspaceId);
  return (promptId, arrivedAt) =>
    wait.promptId === promptId && (isRunning || (wait.server === null && Date.now() - arrivedAt < LOOK_MS));
}

/**
 * Takes the workspace's wait for a prompt that's about to be sent. Returns null once it's taken, the wait
 * that's in the way, or "refused" when it can't be written down. Then nothing may be sent, since a second
 * session wouldn't see it.
 */
export async function takeWait(
  workspaceId: string,
  { promptId, timeoutSec, mode }: Pick<ReplyWait, "promptId" | "timeoutSec" | "mode">
): Promise<ReplyWait | "refused" | null> {
  const text = JSON.stringify({
    envelopeId: promptId,
    workspaceHash: workspaceId,
    target: "codex",
    timeoutSec,
    startedAt: Date.now(),
    mode,
    pid: process.pid,
    host: HOST,
  });
  for (const until = Date.now() + TAKE_LIMIT_MS; Date.now() < until; ) {
    // Windows refuses the name for a moment while another session clears it, so a no is asked again.
    if (create(waitPath(workspaceId), text)) return null;
    const inTheWay = clearEndedWait(workspaceId);
    if (inTheWay) return inTheWay;
    await new Promise((done) => setTimeout(done, TAKE_PAUSE_MS));
  }
  return "refused";
}

/** Ends the wait for a prompt. Another session's stays. */
export function endWait(workspaceId: string, promptId: string): void {
  for (const until = Date.now() + TAKE_LIMIT_MS; Date.now() < until; ) {
    const done = alone(waitPath(workspaceId), () => {
      return readWait(workspaceId)?.promptId !== promptId || removeFile(waitPath(workspaceId));
    });
    if (done) return;
  }
}

/** False when it's there already, or can't be made. */
function create(path: string, text: string): boolean {
  let file: number;
  try {
    mkdirSync(dirname(path), { recursive: true });
    file = openSync(path, "wx");
  } catch {
    return false;
  }
  try {
    writeSync(file, text);
    return true;
  } catch {
    return false;
  } finally {
    closeSync(file);
  }
}

/** Clears away a wait that's over, or returns the one that goes on. FRICTION: another session can make its own
 * wait between any two of these lines. So only one that was read and is over goes, or a file that's too old to
 * be one in the making. */
function clearEndedWait(workspaceId: string): ReplyWait | undefined {
  const path = waitPath(workspaceId);
  return alone(path, () => {
    const wait = readWait(workspaceId);
    const writtenAt = wait === null ? mtimeOf(path) : null;
    if (wait !== null && goesOn(wait, workspaceId)) return wait;
    if (writtenAt !== null && Date.now() - writtenAt < UNWRITTEN_MS) {
      return { promptId: "", startedAt: writtenAt, timeoutSec: 0, mode: "sync", server: null };
    }
    if (wait !== null || writtenAt !== null) removeFile(path);
    return undefined;
  });
}

/** Null when it's gone. */
function mtimeOf(path: string): number | null {
  try {
    return statSync(path).mtimeMs;
  } catch {
    return null;
  }
}
