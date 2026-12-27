import { isKnownCodexModel } from "../../shared/providers/codex/models";
import { writeSessionModel } from "../codexSettings/codexSessionPin";
import { findRolloutPath } from "../codexThread/rolloutFiles";
import { readSessionHeader } from "../../shared/codexSessions/sessionHeader";
import { rewriteRolloutModelSlug } from "../codexThread/rolloutModel";
import type { RecoverableSession } from "../codexThread/sessionRecovery";
import { bridgeThreadDisplayName } from "../codexThread/threadNaming";
import { loadBridgeThreadRecord } from "../codexThread/threadRecord";

/**
 * Finds the sessions to repair and repairs them. What counts is the list of the running Codex. The one in
 * Codex's folder can be from any other version on this PC.
 */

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
  /** For the message when it fails. */
  fromSlug: string | null;
  target: string;
}

export interface RepairOutcome {
  repaired: number;
  failed: Array<{ counter: number; slug: string | null }>;
}

/** Also the current session when Codex hasn't put it on its list yet, as after a first turn that failed. */
export function scanBridgeSessions(
  workspacePath: string | null,
  sessions: RecoverableSession[]
): BridgeSessionScan[] {
  const scanned = sessions.map((session) => ({
    session,
    storedSlug: readSessionHeader(session.rolloutPath)?.model ?? null,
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
    storedSlug: readSessionHeader(rolloutPath)?.model ?? null,
  });
  return scanned;
}

/** Codex would refuse these at the next prompt. A file that names no model is fine. */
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

/** The turns name the model on record, so the file alone wouldn't do. Only the current session has a record. */
function repinIfCurrentSession(
  workspacePath: string | null,
  threadId: string,
  target: string
): void {
  if (workspacePath === null) return;
  if (loadBridgeThreadRecord(workspacePath).threadId !== threadId) return;
  writeSessionModel(workspacePath, target);
}

/** Windows may refuse a file that Codex has open. The rest still goes through. */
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
