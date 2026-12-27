import { statSync } from "node:fs";
import { samePath } from "../../engine/fs/pathIdentity";
import { readSessionHeader } from "../../shared/codexSessions/sessionHeader";
import { listIndexedSessions } from "../../shared/codexSessions/sessionIndex";
import { rolloutPathFinder } from "./rolloutFiles";
import { readRolloutLatestModel } from "./rolloutModel";
import { bridgeThreadNamePattern } from "./threadNaming";
import { loadBridgeThreadRecord, NO_PICKS, saveBridgeThreadRecord } from "./threadRecord";

/** The earlier bridge sessions of a project, and the way back to one of them. */

export interface RecoverableSession {
  threadId: string;
  sessionCounter: number;
  displayName: string;
  createdAt: string | null;
  rolloutPath: string;
}

/** The newest number first. One counts as long as its file is there and names this project's folder. */
export function listRecoverableSessions(workspacePath: string): RecoverableSession[] {
  const pattern = bridgeThreadNamePattern(workspacePath);
  const named = listIndexedSessions().filter(({ name }) => pattern.test(name));
  // Codex's folder can hold thousands of files, so it's only walked for a reason, and once.
  if (named.length === 0) return [];
  const findRollout = rolloutPathFinder();
  return named
    .flatMap(({ id, name, createdAt }) => {
      const rolloutPath = id === null ? null : findRollout(id);
      const cwd = rolloutPath === null ? null : (readSessionHeader(rolloutPath)?.cwd ?? null);
      if (id === null || rolloutPath === null || cwd === null || !samePath(cwd, workspacePath)) return [];
      const sessionCounter = Number(pattern.exec(name)?.[1]);
      return [{ threadId: id, sessionCounter, displayName: name, createdAt: createdAt ?? changedAt(rolloutPath), rolloutPath }];
    })
    .sort((a, b) => b.sessionCounter - a.sessionCounter);
}

function changedAt(path: string): string | null {
  try {
    return statSync(path).mtime.toISOString();
  } catch {
    return null;
  }
}

/** The next prompt goes on with this session. It keeps the model it ran on last, and takes that one's own
 * effort, since the level of the session that was left may not exist there. */
export function recoverBridgeThread(workspacePath: string, session: RecoverableSession): void {
  saveBridgeThreadRecord({
    ...loadBridgeThreadRecord(workspacePath),
    ...NO_PICKS,
    threadId: session.threadId,
    sessionCounter: session.sessionCounter,
    workspacePath,
    lastSuccessAt: null,
    consecutiveFailures: 0,
    lastError: null,
    model: readRolloutLatestModel(session.rolloutPath),
  });
}
