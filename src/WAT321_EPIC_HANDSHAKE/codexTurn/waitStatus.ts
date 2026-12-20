import { readFileSync } from "node:fs";
import { hostname } from "node:os";
import type { BridgeWaitInfo } from "../../engine/bridgeTypes";
import { isPidAlive } from "../../engine/pidLiveness";
import { waitStatusPath } from "../epicHandshakePaths";

/**
 * Reads the wait-status sidecar the MCP server holds while a sync or
 * adaptive `wat321_ask` blocks on Codex: a tooltip shows how long the
 * caller has been waiting, and the late-reply picker leaves that wait's
 * reply to it. Read-only here. Mirror pair with
 * `WAT321_MCP_SERVER/bin/codex/waitStatus.mjs`, which takes and clears it.
 */

interface WaitStatusFile {
  envelopeId: string;
  workspaceHash: string;
  target: "codex";
  timeoutSec: number;
  startedAt: number;
  /** A sidecar without the field came from a sync wait. */
  mode?: BridgeWaitInfo["mode"];
  /** The waiting server process and its machine. An older runtime's
   * sidecar names neither. */
  pid?: number;
  host?: string;
}

const HOST = hostname();

/** A wait cannot outlast the budget its sidecar declares, a timeout
 * for sync and a ceiling for adaptive. One older than that by more than
 * this slack was left by a server that died mid-wait. */
const STALE_SLACK_MS = 10_000;

/** How long a sidecar from an older runtime, which names no process,
 * keeps a fresh reply for its wait. Mirrors `UNSTAMPED_HOLD_MS` in
 * `waitStatus.mjs`. */
const UNSTAMPED_HOLD_MS = 5_000;

function readSidecar(wsHash: string): Partial<WaitStatusFile> | null {
  try {
    const parsed: unknown = JSON.parse(readFileSync(waitStatusPath(wsHash), "utf8"));
    return typeof parsed === "object" && parsed !== null ? (parsed as Partial<WaitStatusFile>) : null;
  } catch {
    return null;
  }
}

/** The wait in progress for this workspace, or null when the sidecar is
 * absent, malformed, or stale. */
export function readWaitStatus(wsHash: string | null): BridgeWaitInfo | null {
  if (!wsHash) return null;
  const parsed = readSidecar(wsHash);
  if (parsed === null) return null;
  if (parsed.workspaceHash !== wsHash) return null;
  if (parsed.target !== "codex") return null;
  if (typeof parsed.timeoutSec !== "number" || parsed.timeoutSec <= 0) return null;
  if (typeof parsed.startedAt !== "number") return null;
  const staleAfterMs = parsed.timeoutSec * 1000 + STALE_SLACK_MS;
  if (Date.now() - parsed.startedAt > staleAfterMs) return null;
  return {
    target: "codex",
    timeoutSec: parsed.timeoutSec,
    startedAt: parsed.startedAt,
    mode: parsed.mode === "adaptive" ? "adaptive" : "sync",
  };
}

/** True while a sidecar that names its server describes a running wait:
 * the budget has not run out and the server is alive, which only this
 * machine can tell. */
function stampedWaitRuns(status: Partial<WaitStatusFile>): boolean {
  if (typeof status.startedAt !== "number" || typeof status.timeoutSec !== "number") return false;
  if (Date.now() - status.startedAt > status.timeoutSec * 1000 + STALE_SLACK_MS) return false;
  return status.host !== HOST || (typeof status.pid === "number" && isPidAlive(status.pid));
}

/** The rule every reader of the Codex reply inbox shares: a reply is
 * left for the wait in flight for it while the sidecar names its prompt
 * and that wait runs. An older runtime's sidecar names no process, so
 * its wait keeps only a reply younger than a few seconds. Read once per
 * listing. Mirrors `readReplyHold` in `waitStatus.mjs`. */
export function readReplyHold(
  wsHash: string | null
): (dispatchId: string | undefined, replyMtimeMs: number) => boolean {
  const status = wsHash ? readSidecar(wsHash) : null;
  return (dispatchId, replyMtimeMs) => {
    if (status === null || dispatchId === undefined || status.envelopeId !== dispatchId) return false;
    return typeof status.pid === "number" && typeof status.host === "string"
      ? stampedWaitRuns(status)
      : Date.now() - replyMtimeMs < UNSTAMPED_HOLD_MS;
  };
}
