import { samePath } from "../../engine/fs/pathIdentity";
import { readSessionHeader } from "../../shared/codexSessions/sessionHeader";
import { type IndexedSession, listIndexedSessions } from "../../shared/codexSessions/sessionIndex";
import { rolloutPathFinder } from "../codexThread/rolloutFiles";
import { ANY_WORKSPACE_THREAD_NAME, projectLabel } from "../codexThread/threadNaming";

/** Why a delete of all sessions found none: a line for each bridge session in Codex's list. Null when there
 * is no bridge session at all. */
export function explainNoSessions(workspacePath: string): { summary: string; lines: string[] } | null {
  const sessions = listIndexedSessions().filter(({ name }) => ANY_WORKSPACE_THREAD_NAME.test(name));
  if (sessions.length === 0) return null;
  const findRollout = rolloutPathFinder();
  const reasonFor = ({ id, name }: IndexedSession): string => {
    if (id === null) return "no id in Codex's list";
    if (!name.startsWith(`${projectLabel(workspacePath)} `)) return "another project's";
    const path = findRollout(id);
    if (path === null) return "file missing on disk";
    const cwd = readSessionHeader(path)?.cwd ?? null;
    if (cwd === null) return "its file doesn't say which folder it's from";
    return samePath(cwd, workspacePath) ? "would be deleted" : `its cwd is "${cwd}", and not "${workspacePath}"`;
  };
  return {
    summary: `no bridge sessions matched this workspace. Scanned ${sessions.length} bridge-pattern session${sessions.length === 1 ? "" : "s"} in the index. Click "View details" for the full breakdown.`,
    lines: sessions.map((session) => `${session.name} (${session.id?.slice(0, 8) ?? "?"}): ${reasonFor(session)}`),
  };
}
