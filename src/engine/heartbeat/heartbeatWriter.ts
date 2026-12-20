import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, unlinkSync } from "node:fs";
import { dirname, join } from "node:path";
import { HEARTBEAT_LINGER_MS } from "../bridgeTypes";
import { writeFileAtomic } from "../fs/atomicWrite";
import { EPIC_HANDSHAKE_DIR } from "../wat321Paths";
import type { Heartbeat } from "./heartbeatTypes";

/**
 * Writes a turn's heartbeat at
 * `<EPIC_HANDSHAKE_DIR>/turn-heartbeat.<dispatchId>.json`. Every
 * workspace's files share that folder, and the reader filters on the
 * `workspaceHash` field. The write is atomic because the reader runs
 * while a turn writes, and a half-written file would fail to parse.
 */

export function heartbeatPath(dispatchId: string): string {
  return join(EPIC_HANDSHAKE_DIR, `turn-heartbeat.${dispatchId}.json`);
}

export function writeHeartbeat(hb: Heartbeat): void {
  const path = heartbeatPath(hb.dispatchId);
  const parent = dirname(path);
  if (!existsSync(parent)) mkdirSync(parent, { recursive: true });
  writeFileAtomic(path, JSON.stringify(hb, null, 2));
}

/** Removes a turn's heartbeat. One left behind only goes stale, which
 * the reader skips. */
export function deleteHeartbeat(dispatchId: string): void {
  try {
    unlinkSync(heartbeatPath(dispatchId));
  } catch {
    // already gone
  }
}

/** Leaves a completed turn's heartbeat for `HEARTBEAT_LINGER_MS`, since
 * the status bar plays a turn's return only from one it has read at
 * `complete`. It is removed then unless a later run of the dispatch has
 * rewritten it. The timer does not hold the process open. */
export function retireHeartbeat(dispatchId: string): void {
  const path = heartbeatPath(dispatchId);
  let retired: string;
  try {
    retired = readFileSync(path, "utf8");
  } catch {
    return;
  }
  const timer = setTimeout(() => {
    try {
      if (readFileSync(path, "utf8") === retired) unlinkSync(path);
    } catch {
      // already gone
    }
  }, HEARTBEAT_LINGER_MS);
  timer.unref?.();
}

/** No live turn goes this long without stamping its heartbeat. */
const DEAD_HEARTBEAT_MS = 60 * 60_000;

/** Removes the heartbeats that processes which died mid-turn left
 * behind, in any workspace, so the folder every reader lists stays a
 * handful of files. */
export function sweepDeadHeartbeats(): void {
  try {
    const now = Date.now();
    for (const name of readdirSync(EPIC_HANDSHAKE_DIR)) {
      if (!name.startsWith("turn-heartbeat.") || !name.endsWith(".json")) continue;
      const path = join(EPIC_HANDSHAKE_DIR, name);
      try {
        if (now - statSync(path).mtimeMs > DEAD_HEARTBEAT_MS) unlinkSync(path);
      } catch {
        // gone already
      }
    }
  } catch {
    // no folder yet, so nothing to sweep
  }
}
