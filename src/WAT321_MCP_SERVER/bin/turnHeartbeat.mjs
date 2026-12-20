import {
  existsSync,
  readdirSync,
  readFileSync,
  unlinkSync } from "node:fs";
import { join } from "node:path";
import { writeFileAtomic } from "./atomicWrite.mjs";
import { returningFlagPath, turnHeartbeatPath } from "./epicHandshakePaths.mjs";
import { EPIC_HANDSHAKE_DIR, ensureDir } from "./wat321Paths.mjs";

/**
 * The per-turn heartbeat sidecar `turn-heartbeat.<dispatchId>.json`
 * under the Epic Handshake root, written by the extension's Codex
 * dispatcher and by this runtime's OpenCode heartbeat. MJS counterpart
 * to `src/engine/heartbeat/`. Every call is best-effort: a missing or
 * torn file reads as no heartbeat.
 */

export function writeTurnHeartbeat(payload) {
  try {
    writeFileAtomic(
      turnHeartbeatPath(payload.dispatchId),
      JSON.stringify(payload, null, 2)
    );
  } catch {
    // best-effort, the widget falls back to idle on a missing file
  }
}

export function deleteTurnHeartbeat(dispatchId) {
  try {
    const path = turnHeartbeatPath(dispatchId);
    if (existsSync(path)) unlinkSync(path);
  } catch {
    // best-effort
  }
}

/** How long a completed turn's heartbeat stays on disk, so the status
 * bar's walk can read `complete` and play the stages it has left.
 * Mirrors `HEARTBEAT_LINGER_MS` in `src/engine/bridgeTypes.ts`. */
const HEARTBEAT_LINGER_MS = 16_000;

/** Remove a completed turn's heartbeat after the linger, unless a later
 * run of the dispatch has rewritten it by then. The timer is unref'd so
 * this process can exit without it, and a file left behind only goes
 * stale. */
export function retireTurnHeartbeat(dispatchId) {
  const path = turnHeartbeatPath(dispatchId);
  let retired;
  try {
    retired = readFileSync(path, "utf8");
  } catch {
    return;
  }
  const t = setTimeout(() => {
    try {
      if (readFileSync(path, "utf8") === retired) unlinkSync(path);
    } catch {
      // already gone
    }
  }, HEARTBEAT_LINGER_MS);
  t.unref?.();
}

function readTurnHeartbeat(dispatchId) {
  try {
    const path = turnHeartbeatPath(dispatchId);
    return JSON.parse(readFileSync(path, "utf8"));
  } catch {
    return null;
  }
}

/** Every readable Codex heartbeat for the workspace. Other workspaces
 * and the OpenCode and Local turns share the directory and are skipped. */
export function listCodexTurnHeartbeats(wsHash) {
  const beats = [];
  try {
    const files = readdirSync(EPIC_HANDSHAKE_DIR).filter(
      (f) => f.startsWith("turn-heartbeat.") && f.endsWith(".json")
    );
    for (const file of files) {
      let beat;
      try {
        beat = JSON.parse(readFileSync(join(EPIC_HANDSHAKE_DIR, file), "utf8"));
      } catch {
        continue;
      }
      if (beat?.workspaceHash !== wsHash) continue;
      if (beat.target === "opencode" || beat.target === "local") continue;
      beats.push(beat);
    }
  } catch {
    // best-effort
  }
  return beats;
}

/** The newest stamp that shows the dispatcher working toward a Codex
 * prompt: its own turn's heartbeat, or while it is still queued, the
 * heartbeat of a Codex turn running ahead of it. 0 when there is none.
 * A finished turn's heartbeat stays on disk for the status bar's last
 * beat, and is no turn ahead. */
export function codexProgressAt(dispatchId, wsHash) {
  const own = readTurnHeartbeat(dispatchId)?.lastProgressAt;
  if (typeof own === "number") return own;
  let newest = 0;
  for (const beat of listCodexTurnHeartbeats(wsHash)) {
    if (beat.stage === "complete") continue;
    if (typeof beat.lastProgressAt === "number") {
      newest = Math.max(newest, beat.lastProgressAt);
    }
  }
  return newest;
}

/** How long the returning flag stands. Mirrors `RETURNING_FLAG_MS` in
 * `src/engine/bridgeTypes.ts`, which the status bar's last stage holds
 * for. */
const RETURNING_FLAG_MS = 3_000;

/** Raise the workspace's returning flag for `RETURNING_FLAG_MS`, so an
 * inline OpenCode or Local reply plays the return beat a Codex reply
 * plays. The timer is unref'd so this process can exit without it. */
export function writeReturningFlag(wsHash) {
  if (typeof wsHash !== "string" || wsHash.length === 0) return;
  try {
    ensureDir(EPIC_HANDSHAKE_DIR);
    const path = returningFlagPath(wsHash);
    writeFileAtomic(path, new Date().toISOString());
    const t = setTimeout(() => {
      try {
        if (existsSync(path)) unlinkSync(path);
      } catch {
        // best-effort
      }
    }, RETURNING_FLAG_MS);
    t.unref?.();
  } catch {
    // best-effort
  }
}
