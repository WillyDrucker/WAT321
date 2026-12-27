import { isWorkspaceFolder } from "../../engine/fs/pathIdentity";
import { isPidAlive } from "../../engine/pidLiveness";
import { type ActivityRank, compareActivity, rankActivity } from "../service/activityRanking";
import type { OpenSession } from "./openSessions";

/** An older Claude Code doesn't say what it runs in, and counts as one of these. */
function runsInWindow({ entrypoint }: OpenSession): boolean {
  return entrypoint === null || entrypoint === "claude-vscode" || entrypoint === "cli";
}

/** True for a session of this window: in its folder, and in the editor or a terminal. A toast tells of its
 * finished turns even while the widget follows another one. */
export function isWindowSession(session: OpenSession, workspacePath: string): boolean {
  return isWorkspaceFolder(workspacePath, session.cwd) && runsInWindow(session);
}

/** Claude Desktop tells the user itself when a turn is done. */
export function isDesktopSession({ entrypoint }: OpenSession): boolean {
  return entrypoint === "claude-desktop";
}

interface SessionRank {
  /** False for one that ended and left its file behind. */
  isAlive: boolean;
  isInFolder: boolean;
  isInWindow: boolean;
  promptedAt: number;
  activity: ActivityRank;
}

/** Positive when `a` comes first. */
function compareSessions(a: SessionRank, b: SessionRank): number {
  return (
    Number(a.isAlive) - Number(b.isAlive) ||
    Number(a.isInFolder) - Number(b.isInFolder) ||
    Number(a.isInWindow) - Number(b.isInWindow) ||
    a.promptedAt - b.promptedAt ||
    compareActivity(a.activity, b.activity)
  );
}

/** The session to follow: the one closest to this window, and of those the one the user typed into last.
 * FRICTION: two sessions at work write in turns, and by that alone the widget would jump between them. */
export function pickOpenSession(sessions: readonly OpenSession[], workspacePath: string, now: number): OpenSession | null {
  const ranked = sessions.map((session) => ({
    session,
    rank: {
      isAlive: isPidAlive(session.pid),
      isInFolder: isWorkspaceFolder(workspacePath, session.cwd),
      isInWindow: runsInWindow(session),
      promptedAt: session.promptedAt,
      activity: rankActivity(session.turn.kind, session.mtime, now),
    },
  }));
  return ranked.sort((a, b) => compareSessions(b.rank, a.rank)).at(0)?.session ?? null;
}
