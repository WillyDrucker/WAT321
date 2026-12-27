import { mkdirSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { HEARTBEAT_LINGER_MS, isBridgeStage, type BridgeStage, type BridgeTarget, type BridgeWaitMode } from "./bridgeTypes";
import { writeFileAtomic } from "./fs/atomicWrite";
import { removeFile } from "./fs/remove";
import { numberIn, objectIn, readJsonObject, textIn, type JsonObject } from "./json";
import { EPIC_HANDSHAKE_DIR } from "./wat321Paths";

/**
 * A turn's sign of life: one small file, written again and again while a backend works on a prompt. The
 * status bar plays its stages from it, and an adaptive wait goes on for as long as it keeps coming.
 */
export interface Heartbeat {
  /** The prompt the turn answers. */
  dispatchId: string;
  target: BridgeTarget;
  /** The files of every workspace lie in one folder. */
  workspaceHash: string;
  /** Codex goes through all five. The others say `working` once their answer begins. */
  stage: BridgeStage;
  /** The tool Codex is running right now. */
  activeTool: string | null;
  /** The last stamp, also of a turn that's alive and quiet. */
  lastProgressAt: number;
  /** The last sign from the model itself. Only Codex's turns have it. */
  lastActivityAt?: number;
  turnStartedAt?: number;
  /** When each stage began, as far as the turn got. */
  stageEnteredAt?: Partial<Record<BridgeStage, number>>;
  /** How the caller of this turn waits, which can differ from what the workspace is set to. */
  waitMode?: BridgeWaitMode;
}

/** Codex restamps a quiet turn every minute, and the others every few seconds. So two minutes without one
 * mean that nobody is there any more. */
export const HEARTBEAT_STALE_MS = 120_000;
const LEFT_BEHIND_MS = 60 * 60_000;

export function writeHeartbeat(beat: Heartbeat): void {
  try {
    mkdirSync(EPIC_HANDSHAKE_DIR, { recursive: true });
  } catch {
    return;
  }
  writeFileAtomic(heartbeatPath(beat.dispatchId), JSON.stringify(beat, null, 2));
}

export function deleteHeartbeat(dispatchId: string): void {
  removeFile(heartbeatPath(dispatchId));
}

/** Leaves the last one of a finished turn for a while. The status bar plays the way back only from one it
 * has seen at `complete`. A later run of the same prompt keeps its own. */
export function retireHeartbeat(dispatchId: string): void {
  const last = textOf(heartbeatPath(dispatchId));
  if (last === null) return;
  setTimeout(() => {
    if (textOf(heartbeatPath(dispatchId)) === last) deleteHeartbeat(dispatchId);
  }, HEARTBEAT_LINGER_MS).unref();
}

/** Removes what processes left behind that ended in the middle of a turn, in any workspace. */
export function sweepDeadHeartbeats(): void {
  for (const path of heartbeatFiles()) {
    try {
      if (Date.now() - statSync(path).mtimeMs > LEFT_BEHIND_MS) removeFile(path);
    } catch {
      // gone already
    }
  }
}

/** All of a workspace, whatever their age. */
export function readHeartbeats(workspaceId: string): Heartbeat[] {
  return heartbeatFiles().flatMap((path) => {
    const beat = readHeartbeat(path);
    return beat?.workspaceHash === workspaceId ? [beat] : [];
  });
}

/** The newest one of a live turn. While `followed` lives it's that one, so whoever shows a turn doesn't
 * jump to another that runs beside it. */
export function readNewestHeartbeat(workspaceId: string, followed?: string): Heartbeat | null {
  const beat = followed === undefined ? null : readHeartbeat(heartbeatPath(followed));
  if (beat?.workspaceHash === workspaceId && isLive(beat)) return beat;
  return newestOf(readHeartbeats(workspaceId));
}

/** The newest one of a turn that's still running on a backend. */
export function readRunningHeartbeat(workspaceId: string, target: BridgeTarget): Heartbeat | null {
  return newestOf(readHeartbeats(workspaceId).filter((beat) => beat.target === target && beat.stage !== "complete"));
}

function newestOf(beats: Heartbeat[]): Heartbeat | null {
  return beats.filter(isLive).sort((a, b) => b.lastProgressAt - a.lastProgressAt)[0] ?? null;
}

function isLive(beat: Heartbeat): boolean {
  return Date.now() - beat.lastProgressAt <= HEARTBEAT_STALE_MS;
}

function heartbeatPath(dispatchId: string): string {
  return join(EPIC_HANDSHAKE_DIR, `turn-heartbeat.${dispatchId}.json`);
}

function heartbeatFiles(): string[] {
  try {
    return readdirSync(EPIC_HANDSHAKE_DIR)
      .filter((name) => /^turn-heartbeat\..*\.json$/.test(name))
      .map((name) => join(EPIC_HANDSHAKE_DIR, name));
  } catch {
    return [];
  }
}

function readHeartbeat(path: string): Heartbeat | null {
  const file = readJsonObject(path);
  const dispatchId = textIn(file, "dispatchId");
  const workspaceHash = textIn(file, "workspaceHash");
  if (file === null || dispatchId === null || workspaceHash === null || !isBridgeStage(file.stage)) return null;
  const { target, waitMode } = file;
  return {
    dispatchId,
    workspaceHash,
    stage: file.stage,
    // Before there were others, only Codex's turns had one, and it said nothing of its backend.
    target: target === "opencode" || target === "local" ? target : "codex",
    activeTool: textIn(file, "activeTool"),
    lastProgressAt: numberIn(file, "lastProgressAt") ?? 0,
    lastActivityAt: numberIn(file, "lastActivityAt") ?? undefined,
    turnStartedAt: numberIn(file, "turnStartedAt") ?? undefined,
    stageEnteredAt: stageTimes(objectIn(file, "stageEnteredAt")),
    waitMode: waitMode === "standard" || waitMode === "adaptive" || waitMode === "fire-and-forget" ? waitMode : undefined,
  };
}

function stageTimes(times: JsonObject | null): Heartbeat["stageEnteredAt"] {
  if (times === null) return undefined;
  return Object.fromEntries(Object.entries(times).filter(([stage, at]) => isBridgeStage(stage) && typeof at === "number"));
}

function textOf(path: string): string | null {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return null;
  }
}
