import { isKnownCodexModel } from "../../shared/providers/codex/models";
import { writeSessionModel } from "../codexSettings/codexSessionSettings";
import { findRolloutPath } from "../codexThread/rolloutFiles";
import { readRolloutModelSlug, rewriteRolloutModelSlug } from "../codexThread/rolloutModel";
import type { RecoverableSession } from "../codexThread/sessionRecovery";
import { bridgeThreadDisplayName } from "../codexThread/threadNaming";
import { loadBridgeThreadRecord } from "../codexThread/threadRecord";

/**
 * The disk side of Repair Sessions: which bridge sessions exist, what
 * model slug each rollout stores, which of those the running Codex no
 * longer lists, and the rewrite that repairs one. Validity comes from
 * the live `model/list` catalog, never from `~/.codex/models_cache.json`,
 * which any codex on the machine may have overwritten. The pickers in
 * `repairSessionsPicker.ts` and `forceRepairFlow.ts` own every toast.
 */

/** One bridge session and the slug its rollout stores, whether or not
 * the slug is valid. Force repair shows these as they are on disk. */
interface BridgeSessionScan {
  session: RecoverableSession;
  storedSlug: string | null;
}

export interface RepairCandidate {
  session: RecoverableSession;
  badSlug: string;
}

interface RepairEntry {
  session: RecoverableSession;
  /** What the rollout stored before the rewrite, for the failure toast. */
  fromSlug: string | null;
  target: string;
}

export interface RepairOutcome {
  repaired: number;
  failed: Array<{ counter: number; slug: string | null }>;
}

/** Every bridge session of the workspace, from two sources: the listed
 * `sessions`, and the live record's thread, which Codex may not have
 * indexed yet when its first turn failed. A session with no rollout on
 * disk is left out, since delete or reset is the answer there. */
export function scanBridgeSessions(
  workspacePath: string | null,
  sessions: RecoverableSession[]
): BridgeSessionScan[] {
  const scanned = sessions.map((session) => ({
    session,
    storedSlug: readRolloutModelSlug(session.rolloutPath),
  }));
  if (workspacePath === null) return scanned;

  const rec = loadBridgeThreadRecord(workspacePath);
  if (rec.threadId === null) return scanned;
  if (sessions.some((s) => s.threadId === rec.threadId)) return scanned;
  const rolloutPath = findRolloutPath(rec.threadId);
  if (rolloutPath === null) return scanned;
  scanned.push({
    session: {
      threadId: rec.threadId,
      sessionCounter: rec.sessionCounter,
      displayName: bridgeThreadDisplayName(workspacePath, rec.sessionCounter),
      createdAt: null,
      rolloutPath,
    },
    storedSlug: readRolloutModelSlug(rolloutPath),
  });
  return scanned;
}

/** The sessions whose stored model the running app-server does not
 * list, which Codex would refuse on the next resume. A rollout whose
 * header carries no slug is skipped. */
export function findRepairableSessions(
  workspacePath: string | null,
  sessions: RecoverableSession[]
): RepairCandidate[] {
  const out: RepairCandidate[] = [];
  for (const scanned of scanBridgeSessions(workspacePath, sessions)) {
    const slug = scanned.storedSlug;
    if (slug === null || isKnownCodexModel(slug)) continue;
    out.push({ session: scanned.session, badSlug: slug });
  }
  return out;
}

/** Repoint the live session's pin at a repaired slug. The rollout
 * rewrite alone is not enough: `thread/resume` reads the rollout, but
 * every `turn/start` re-sends the pinned model, so a pin left on the
 * bad slug would undo the repair on the next turn. Only the live
 * thread has a pin. */
function repinIfCurrentSession(
  workspacePath: string | null,
  threadId: string,
  target: string
): void {
  if (workspacePath === null) return;
  if (loadBridgeThreadRecord(workspacePath).threadId !== threadId) return;
  writeSessionModel(workspacePath, target);
}

/** Rewrite each entry's rollout header to its target and repin the
 * live session. Windows may refuse the rewrite while Codex still has
 * the file open, and those entries land in `failed`. */
export function applyRepairs(
  entries: RepairEntry[],
  workspacePath: string | null
): RepairOutcome {
  let repaired = 0;
  const failed: RepairOutcome["failed"] = [];
  for (const entry of entries) {
    if (rewriteRolloutModelSlug(entry.session.rolloutPath, entry.target)) {
      repaired++;
      repinIfCurrentSession(workspacePath, entry.session.threadId, entry.target);
    } else {
      failed.push({ counter: entry.session.sessionCounter, slug: entry.fromSlug });
    }
  }
  return { repaired, failed };
}
