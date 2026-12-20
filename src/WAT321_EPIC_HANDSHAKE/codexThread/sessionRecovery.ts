import { existsSync, readFileSync, statSync } from "node:fs";
import { samePath } from "../../engine/fs/pathIdentity";
import { CODEX_SESSION_INDEX_PATH } from "../../shared/providers/codex/codexHome";
import { readRolloutCwd, rolloutPathFinder } from "./rolloutFiles";
import { readRolloutLatestModel } from "./rolloutModel";
import { bridgeThreadNamePattern } from "./threadNaming";
import {
  loadBridgeThreadRecord,
  saveBridgeThreadRecord,
  type BridgeThreadRecord,
} from "./threadRecord";

/**
 * Lists the earlier bridge sessions a workspace can return to, and
 * reattaches the bridge record to one. Codex keeps an index entry after
 * a session is deleted, so an entry counts only while its rollout file
 * exists and its header names this workspace.
 */

export interface RecoverableSession {
  threadId: string;
  sessionCounter: number;
  displayName: string;
  createdAt: string | null;
  /** The session's rollout file, which every listed session has. */
  rolloutPath: string;
}

/** This workspace's bridge sessions in Codex's index, newest counter
 * first. Read-only. */
export function listRecoverableSessions(workspacePath: string): RecoverableSession[] {
  const pattern = bridgeThreadNamePattern(workspacePath);
  if (!existsSync(CODEX_SESSION_INDEX_PATH)) return [];

  const out: RecoverableSession[] = [];
  // The sessions folder is walked once, and only when the index names
  // a session of this workspace.
  let findRollout: ((threadId: string) => string | null) | null = null;
  try {
    const raw = readFileSync(CODEX_SESSION_INDEX_PATH, "utf8");
    for (const line of raw.split("\n")) {
      if (!line.trim()) continue;
      try {
        const entry = JSON.parse(line) as {
          id?: string;
          thread_name?: string;
          created_at?: string;
        };
        const name = entry.thread_name ?? "";
        const m = pattern.exec(name);
        if (m === null) continue;
        const counter = parseInt(m[1], 10);
        if (!Number.isFinite(counter)) continue;
        if (entry.id === undefined) continue;
        findRollout ??= rolloutPathFinder();
        const rolloutPath = findRollout(entry.id);
        if (rolloutPath === null) continue;
        // The name matches on the folder's base name only, so the
        // rollout's own working directory decides ownership.
        const rolloutCwd = readRolloutCwd(rolloutPath);
        if (rolloutCwd === null || !samePath(rolloutCwd, workspacePath)) {
          continue;
        }
        let mtime: string | null = null;
        try {
          mtime = new Date(statSync(rolloutPath).mtimeMs).toISOString();
        } catch {
          // best-effort: the index's own date stands in
        }
        out.push({
          threadId: entry.id,
          sessionCounter: counter,
          displayName: name,
          createdAt: entry.created_at ?? mtime,
          rolloutPath,
        });
      } catch {
        // skip malformed line
      }
    }
  } catch {
    // best-effort: return what was read
  }
  out.sort((a, b) => b.sessionCounter - a.sessionCounter);
  return out;
}

/** Point the bridge record at an existing Codex thread. Keeps the
 * record's creation and reset times and clears its failure state. */
export function recoverBridgeThread(
  workspacePath: string,
  session: RecoverableSession
): BridgeThreadRecord {
  const current = loadBridgeThreadRecord(workspacePath);
  const next: BridgeThreadRecord = {
    threadId: session.threadId,
    sessionCounter: session.sessionCounter,
    workspacePath,
    createdAt: current.createdAt,
    lastResetAt: current.lastResetAt,
    lastSuccessAt: null,
    consecutiveFailures: 0,
    lastError: null,
    // The recovered session's own model, never the one the record held
    // for the session being left. A null effort then takes that model's
    // default, where a carried level might be one it does not offer.
    model: readRolloutLatestModel(session.rolloutPath),
    effort: null,
    // A different thread starts at standard speed.
    serviceTier: null,
    // Decided here from the session's own rollout. Left unresolved, the
    // pin migration would run and a leftover flag could outrank the
    // rollout, pinning the thread to a model it never ran.
    pinResolved: true,
  };
  saveBridgeThreadRecord(next);
  return next;
}
