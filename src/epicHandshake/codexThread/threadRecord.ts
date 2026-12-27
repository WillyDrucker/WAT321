import { mkdirSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { writeFileAtomic } from "../../engine/fs/atomicWrite";
import { readJsonObject } from "../../engine/json";
import { EPIC_HANDSHAKE_DIR } from "../../engine/wat321Paths";
import { workspaceHash } from "../../engine/workspaceHash";
import { nextCollisionFreeCounter } from "./threadNaming";

/** The bridge's record of its Codex session, one file per project. */
export interface BridgeThreadRecord {
  /** Null when the next prompt starts one. */
  threadId: string | null;
  /** The number in the session's name. */
  sessionCounter: number;
  workspacePath: string;
  createdAt: string;
  lastResetAt: string | null;
  /** For the tick on the status bar. */
  lastSuccessAt: string | null;
  /** In a row. After enough of them the next prompt starts a new session. */
  consecutiveFailures: number;
  lastError: string | null;
  /** What the user picked, or what the session started on. Null is what Codex recommends, and standard speed. */
  model: string | null;
  effort: string | null;
  serviceTier: string | null;
}

export const NO_PICKS = { model: null, effort: null, serviceTier: null } as const;

function recordPath(workspacePath: string): string {
  return join(EPIC_HANDSHAKE_DIR, `bridge-thread.${workspaceHash(workspacePath)}.json`);
}

/** An older version wrote fewer fields. */
function withDefaults(
  stored: Partial<BridgeThreadRecord>,
  workspacePath: string
): BridgeThreadRecord {
  return {
    threadId: stored.threadId ?? null,
    sessionCounter: stored.sessionCounter ?? 1,
    workspacePath: stored.workspacePath ?? workspacePath,
    createdAt: stored.createdAt ?? new Date().toISOString(),
    lastResetAt: stored.lastResetAt ?? null,
    lastSuccessAt: stored.lastSuccessAt ?? null,
    consecutiveFailures: stored.consecutiveFailures ?? 0,
    lastError: stored.lastError ?? null,
    model: stored.model || null,
    effort: stored.effort || null,
    serviceTier: stored.serviceTier || null,
  };
}

export function loadBridgeThreadRecordIfExists(workspacePath: string): BridgeThreadRecord | null {
  const stored = readJsonObject(recordPath(workspacePath)) as Partial<BridgeThreadRecord> | null;
  return stored === null ? null : withDefaults(stored, workspacePath);
}

/** Those of all projects, for the health report. */
export function listBridgeThreadRecords(): BridgeThreadRecord[] {
  let names: string[];
  try {
    names = readdirSync(EPIC_HANDSHAKE_DIR);
  } catch {
    return [];
  }
  return names
    .filter((name) => /^bridge-thread\..+\.json$/.test(name))
    .flatMap((name) => {
      const stored = readJsonObject(join(EPIC_HANDSHAKE_DIR, name)) as Partial<BridgeThreadRecord> | null;
      return stored === null ? [] : [withDefaults(stored, name)];
    });
}

export function loadBridgeThreadRecord(workspacePath: string): BridgeThreadRecord {
  return loadBridgeThreadRecordIfExists(workspacePath) ?? withDefaults({}, workspacePath);
}

/** False when it couldn't be written. */
export function saveBridgeThreadRecord(record: BridgeThreadRecord): boolean {
  mkdirSync(EPIC_HANDSHAKE_DIR, { recursive: true });
  return writeFileAtomic(recordPath(record.workspacePath), JSON.stringify(record, null, 2));
}

export function clearBridgeErrorState(workspacePath: string): BridgeThreadRecord {
  const next = { ...loadBridgeThreadRecord(workspacePath), consecutiveFailures: 0, lastError: null };
  saveBridgeThreadRecord(next);
  return next;
}

/** The next prompt starts a new session with nothing picked, so a reset is also the way back to what Codex
 * recommends. */
export function resetBridgeThread(workspacePath: string): BridgeThreadRecord {
  const next: BridgeThreadRecord = {
    ...loadBridgeThreadRecord(workspacePath),
    ...NO_PICKS,
    threadId: null,
    sessionCounter: nextCollisionFreeCounter(workspacePath),
    lastResetAt: new Date().toISOString(),
  };
  saveBridgeThreadRecord(next);
  return next;
}
