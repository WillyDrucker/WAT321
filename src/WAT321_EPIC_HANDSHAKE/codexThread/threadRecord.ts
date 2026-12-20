import { mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { writeFileAtomic } from "../../engine/fs/atomicWrite";
import { EPIC_HANDSHAKE_DIR } from "../../engine/wat321Paths";
import { workspaceHash } from "../../engine/workspaceHash";
import { nextCollisionFreeCounter } from "./threadNaming";

/**
 * The bridge's record of its Codex session, one file per workspace:
 * the thread id, the counter behind the S<N> name, the failure count,
 * and the session's pinned model, effort, and speed. WAT321 holds the
 * pin because Codex does not: a thread resumed cold reports the
 * `config.toml` model, not the one it last ran.
 */

export interface BridgeThreadRecord {
  /** The Codex thread, or null when the next prompt starts a fresh one. */
  threadId: string | null;
  /** The N in the thread's S<N> name. */
  sessionCounter: number;
  /** The workspace this record belongs to. Also in the file name as a
   * hash, and kept here so the record names its owner. */
  workspacePath: string;
  createdAt: string;
  lastResetAt: string | null;
  /** When a prompt last succeeded. Arms the delivered flash on the
   * widget and shows in the health report. */
  lastSuccessAt?: string | null;
  /** Failures in a row since the last success. Enough of them rotate
   * the session to a fresh thread. */
  consecutiveFailures?: number;
  lastError?: string | null;
  /** The model this session runs, set when the thread is born from
   * what Codex recommends then, and changed only by the user's pick.
   * Null means Codex's live recommendation: the next spawn pins it, and
   * a thread already running takes it on each turn. */
  model?: string | null;
  /** Reasoning effort, with the lifetime and null meaning of `model`. */
  effort?: string | null;
  /** Speed tier, the id `turn/start` takes as `serviceTier`. Null means
   * standard, which is sent by name because an omitted tier inherits
   * `config.toml`. */
  serviceTier?: string | null;
  /** True once the pin was decided, onto a model or cleared on purpose.
   * It separates the two meanings of a null model: unresolved is a
   * record from before pins existed, whose model is recovered from its
   * rollout, and resolved is a reset, which must not be recovered back
   * to the model the user just cleared. */
  pinResolved?: boolean;
}

function recordPath(workspacePath: string): string {
  return join(EPIC_HANDSHAKE_DIR, `bridge-thread.${workspaceHash(workspacePath)}.json`);
}

/** Fill every field of a parsed record, so a field added to
 * `BridgeThreadRecord` gets its default in one place. */
function hydrate(
  parsed: Partial<BridgeThreadRecord>,
  workspacePath: string
): BridgeThreadRecord {
  return {
    threadId: parsed.threadId ?? null,
    sessionCounter: parsed.sessionCounter ?? 1,
    workspacePath: parsed.workspacePath ?? workspacePath,
    createdAt: parsed.createdAt ?? new Date().toISOString(),
    lastResetAt: parsed.lastResetAt ?? null,
    lastSuccessAt: parsed.lastSuccessAt ?? null,
    consecutiveFailures: parsed.consecutiveFailures ?? 0,
    lastError: parsed.lastError ?? null,
    model: parsed.model ?? null,
    effort: parsed.effort ?? null,
    serviceTier: parsed.serviceTier ?? null,
    pinResolved: parsed.pinResolved ?? false,
  };
}

/** The record for a workspace, or null when it has none or the file
 * cannot be read. For a caller that treats "no session yet" apart from
 * a record of defaults. */
export function loadBridgeThreadRecordIfExists(
  workspacePath: string
): BridgeThreadRecord | null {
  const path = recordPath(workspacePath);
  try {
    const parsed = JSON.parse(
      readFileSync(path, "utf8")
    ) as Partial<BridgeThreadRecord>;
    return hydrate(parsed, workspacePath);
  } catch {
    return null;
  }
}

/** The record for a workspace, or a blank one when it has none. */
export function loadBridgeThreadRecord(workspacePath: string): BridgeThreadRecord {
  return loadBridgeThreadRecordIfExists(workspacePath) ?? hydrate({}, workspacePath);
}

/** Atomic write of the record. False when the write fails, which a
 * caller about to delete the only other copy of some state has to
 * check before it deletes. */
export function saveBridgeThreadRecord(record: BridgeThreadRecord): boolean {
  const path = recordPath(record.workspacePath);
  mkdirSync(dirname(path), { recursive: true });
  return writeFileAtomic(path, JSON.stringify(record, null, 2));
}

/** Clear the failure count and message and keep the session, so the
 * user can acknowledge a passing failure without rotating. */
export function clearBridgeErrorState(workspacePath: string): BridgeThreadRecord {
  const current = loadBridgeThreadRecord(workspacePath);
  const next: BridgeThreadRecord = {
    ...current,
    consecutiveFailures: 0,
    lastError: null,
  };
  saveBridgeThreadRecord(next);
  return next;
}

/** Reset: drop the thread, so the next prompt starts a fresh session
 * under the number a spawn will pick. Model, effort, and speed go with
 * the thread. A pin belongs to the session that carried it, which makes
 * a reset the way back to what Codex recommends now. */
export function resetBridgeThread(workspacePath: string): BridgeThreadRecord {
  const current = loadBridgeThreadRecord(workspacePath);
  const next: BridgeThreadRecord = {
    ...current,
    threadId: null,
    sessionCounter: nextCollisionFreeCounter(workspacePath),
    lastResetAt: new Date().toISOString(),
    model: null,
    effort: null,
    serviceTier: null,
    pinResolved: true,
  };
  saveBridgeThreadRecord(next);
  return next;
}
