import { isWorkspaceFolder } from "../engine/fs/pathIdentity";
import { isPidAlive } from "../engine/pidLiveness";
import {
  compareActivity,
  rankActivity,
  type ActivityRank,
} from "../shared/sessionTokens/activityRanking";
import type { SessionCandidate } from "./transcriptDiscovery";

/**
 * Which of a workspace's open Claude sessions the widget follows: the
 * one closest to this window, and of those the one the user typed into
 * last. Constraint: two sessions at work write in turns, so an order by
 * activity alone hands the widget back and forth every few seconds.
 */

/** The entrypoints of a session run in the editor or in a terminal. Any
 * other is a different app or a script. */
const WINDOW_ENTRYPOINTS: ReadonlySet<string> = new Set(["claude-vscode", "cli"]);

/** A process file that names no entrypoint counts as one of them. */
function isWindowApp(candidate: SessionCandidate): boolean {
  const { entrypoint } = candidate.entry;
  return entrypoint === undefined || WINDOW_ENTRYPOINTS.has(entrypoint);
}

/** True for a session of this window itself: in its folder, and run in
 * the editor or a terminal. Such a session announces a finished turn
 * even while the widget follows another. */
export function isWindowSession(candidate: SessionCandidate, workspacePath: string): boolean {
  return isWorkspaceFolder(workspacePath, candidate.entry.cwd) && isWindowApp(candidate);
}

/** True for a session of Claude Desktop, which notifies the user of a
 * finished turn itself. */
export function isDesktopSession(candidate: SessionCandidate): boolean {
  return candidate.entry.entrypoint === "claude-desktop";
}

interface SessionRank {
  /** False when a process ended and left its file behind. */
  alive: boolean;
  inFolder: boolean;
  windowApp: boolean;
  /** 0 with no prompt typed since the process started. */
  promptedAt: number;
  activity: ActivityRank;
}

/** Positive when `a` outranks `b`, in the order the fields are listed. */
function compareSessions(a: SessionRank, b: SessionRank): number {
  return (
    Number(a.alive) - Number(b.alive) ||
    Number(a.inFolder) - Number(b.inFolder) ||
    Number(a.windowApp) - Number(b.windowApp) ||
    a.promptedAt - b.promptedAt ||
    compareActivity(a.activity, b.activity)
  );
}

/** The session to follow, or null with none open. */
export function rankActiveSession(
  candidates: readonly SessionCandidate[],
  workspacePath: string,
  now: number
): SessionCandidate | null {
  let best: { candidate: SessionCandidate; rank: SessionRank } | null = null;
  for (const candidate of candidates) {
    const { entry, turnState, mtime } = candidate;
    const rank: SessionRank = {
      alive: isPidAlive(entry.pid),
      inFolder: isWorkspaceFolder(workspacePath, entry.cwd),
      windowApp: isWindowApp(candidate),
      promptedAt: entry.promptedAt ?? 0,
      activity: rankActivity(turnState, mtime, now),
    };
    if (best === null || compareSessions(rank, best.rank) > 0) best = { candidate, rank };
  }
  return best?.candidate ?? null;
}
