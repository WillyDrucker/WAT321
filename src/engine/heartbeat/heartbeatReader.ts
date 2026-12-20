import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { isBridgeStage, type BridgeTarget } from "../bridgeTypes";
import { EPIC_HANDSHAKE_DIR } from "../wat321Paths";
import type { Heartbeat } from "./heartbeatTypes";
import { heartbeatPath } from "./heartbeatWriter";

/**
 * Reads the per-turn heartbeat files that `heartbeatWriter.ts` and the
 * MCP runtime write under the Epic Handshake root. The bridge stage
 * coordinator drives the stage display from them, and the menu reads
 * them for its in-flight row. Each dispatch has its own file, and every
 * workspace's files share the folder.
 */

/** A heartbeat older than this is a dead turn: every writer refreshes
 * on each progress signal. */
const HEARTBEAT_STALENESS_MS = 120_000;

interface LiveHeartbeat {
  beat: Heartbeat;
  mtime: number;
}

function normalizeHeartbeat(
  parsed: Partial<Heartbeat>,
  mtime: number
): Heartbeat | null {
  if (typeof parsed.dispatchId !== "string") return null;
  if (typeof parsed.workspaceHash !== "string") return null;
  if (!isBridgeStage(parsed.stage)) return null;
  return {
    dispatchId: parsed.dispatchId,
    // Every writer stamps a target. A file without one predates that
    // and can only have come from the Codex dispatcher.
    target:
      parsed.target === "opencode" || parsed.target === "local"
        ? parsed.target
        : "codex",
    workspaceHash: parsed.workspaceHash,
    stage: parsed.stage,
    activeTool: parsed.activeTool ?? null,
    lastProgressAt:
      typeof parsed.lastProgressAt === "number" ? parsed.lastProgressAt : mtime,
    lastActivityAt:
      typeof parsed.lastActivityAt === "number" ? parsed.lastActivityAt : undefined,
    stageEnteredAt:
      parsed.stageEnteredAt && typeof parsed.stageEnteredAt === "object"
        ? parsed.stageEnteredAt
        : undefined,
    turnStartedAt:
      typeof parsed.turnStartedAt === "number" ? parsed.turnStartedAt : undefined,
    waitMode:
      parsed.waitMode === "standard" ||
      parsed.waitMode === "adaptive" ||
      parsed.waitMode === "fire-and-forget"
        ? parsed.waitMode
        : undefined,
  };
}

/** The workspace's live heartbeat in `path`, or null when the file is
 * gone, stale, not a heartbeat, or another workspace's. */
function readLiveHeartbeat(path: string, wsHash: string, now: number): LiveHeartbeat | null {
  try {
    const mtime = statSync(path).mtimeMs;
    if (now - mtime > HEARTBEAT_STALENESS_MS) return null;
    const parsed: unknown = JSON.parse(readFileSync(path, "utf8"));
    if (typeof parsed !== "object" || parsed === null) return null;
    if ((parsed as Partial<Heartbeat>).workspaceHash !== wsHash) return null;
    const beat = normalizeHeartbeat(parsed as Partial<Heartbeat>, mtime);
    return beat === null ? null : { beat, mtime };
  } catch {
    return null;
  }
}

/** The freshest of the workspace's live heartbeats that `accept` takes,
 * or null. Other workspaces' files share the folder and are skipped. */
function newestHeartbeat(
  wsHash: string,
  now: number,
  accept: (beat: Heartbeat) => boolean
): Heartbeat | null {
  let newest: LiveHeartbeat | null = null;
  try {
    for (const f of readdirSync(EPIC_HANDSHAKE_DIR)) {
      if (!f.startsWith("turn-heartbeat.") || !f.endsWith(".json")) continue;
      const live = readLiveHeartbeat(join(EPIC_HANDSHAKE_DIR, f), wsHash, now);
      if (live === null || !accept(live.beat)) continue;
      if (newest === null || live.mtime > newest.mtime) newest = live;
    }
  } catch {
    return null;
  }
  return newest?.beat ?? null;
}

/** The freshest live heartbeat for the workspace, or null. A caller
 * already following one turn passes its id, and that turn's heartbeat
 * then wins over a fresher one from a parallel dispatch, so the caller
 * does not flip between turns. */
export function readNewestHeartbeat(
  wsHash: string | null,
  preferredDispatchId?: string
): Heartbeat | null {
  if (!wsHash) return null;
  const now = Date.now();
  // A followed turn is read by name, which spares the stage display a
  // folder scan on every tick.
  if (preferredDispatchId !== undefined) {
    const followed = readLiveHeartbeat(heartbeatPath(preferredDispatchId), wsHash, now);
    if (followed?.beat.dispatchId === preferredDispatchId) return followed.beat;
  }
  return newestHeartbeat(wsHash, now, () => true);
}

/** The freshest heartbeat of a turn still running on `target`, or
 * null. A finished turn's heartbeat lingers for the status bar's walk
 * and is no running turn. */
export function readRunningHeartbeat(
  wsHash: string | null,
  target: BridgeTarget
): Heartbeat | null {
  if (!wsHash) return null;
  return newestHeartbeat(
    wsHash,
    Date.now(),
    (beat) => beat.target === target && beat.stage !== "complete"
  );
}
