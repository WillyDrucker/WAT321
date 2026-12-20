import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { isSameWorkspaceTree } from "../engine/fs/pathIdentity";
import { CLAUDE_PROJECTS_DIR, claudeProjectKey } from "../shared/providers/claude/claudeHome";
import {
  compareActivity,
  rankActivity,
  type ActivityRank,
} from "../shared/sessionTokens/activityRanking";
import { isTurnInFlight, type LastEntryKind, type TurnReading } from "../shared/turnState";
import type { ClaudeSessionEntry } from "./claudeSessionTokenTypes";
import type { TranscriptTailCache } from "./transcriptTailCache";

/**
 * The live Claude sessions of a workspace, from the process files in
 * `~/.claude/sessions/`. `walkWorkspaceSessions` does the reading once
 * per poll, and the pick and the tally work from its result.
 */

/** One live session as the walk read it. `turnState` is `unknown` and
 * `mtime` is the session's start when its transcript cannot be read. */
export interface SessionCandidate {
  entry: ClaudeSessionEntry;
  transcriptPath: string;
  mtime: number;
  turnState: LastEntryKind;
  /** The time on the entry that completed its newest turn, or null. */
  completedTurnAt: number | null;
}

/** Every live session whose cwd is in this workspace's tree. The match
 * runs both ways, so a session started in a subfolder still counts. A
 * transcript's tail is read only when the file changed since `tails`
 * last read it. */
export function walkWorkspaceSessions(
  sessionsDir: string,
  workspacePath: string,
  tails: TranscriptTailCache
): SessionCandidate[] {
  let files: string[];
  try {
    files = readdirSync(sessionsDir).filter((f) => f.endsWith(".json"));
  } catch {
    return [];
  }

  tails.beginWalk();
  const candidates: SessionCandidate[] = [];
  const walked = new Set<string>();

  for (const file of files) {
    try {
      const entry: ClaudeSessionEntry = JSON.parse(
        readFileSync(join(sessionsDir, file), "utf8")
      );
      if (!isSameWorkspaceTree(workspacePath, entry.cwd)) continue;

      const transcriptPath = join(
        CLAUDE_PROJECTS_DIR,
        claudeProjectKey(entry.cwd),
        `${entry.sessionId}.jsonl`
      );
      walked.add(transcriptPath);
      let mtime = entry.startedAt;
      let turn: TurnReading = { kind: "unknown", completedAt: null };
      try {
        const st = statSync(transcriptPath);
        mtime = st.mtimeMs;
        turn = tails.turnOf(transcriptPath, st.mtimeMs, st.size);
      } catch {
        // No transcript yet: the session's start stands in.
      }

      candidates.push({
        entry,
        transcriptPath,
        mtime,
        turnState: turn.kind,
        completedTurnAt: turn.completedAt,
      });
    } catch {
      continue;
    }
  }

  tails.retain(walked);
  return candidates;
}

/** The session to follow, by the shared activity order. `claude-vscode`
 * wins a full tie, so the editor's own session takes the widget over a
 * terminal twin. */
export function rankActiveSession(
  candidates: readonly SessionCandidate[],
  now: number
): ClaudeSessionEntry | null {
  let best: { entry: ClaudeSessionEntry; rank: ActivityRank } | null = null;
  for (const c of candidates) {
    const rank = rankActivity(c.turnState, c.mtime, now);
    if (best !== null) {
      const cmp = compareActivity(rank, best.rank);
      const beats =
        cmp > 0 ||
        (cmp === 0 &&
          c.entry.entrypoint === "claude-vscode" &&
          best.entry.entrypoint !== "claude-vscode");
      if (!beats) continue;
    }
    best = { entry: c.entry, rank };
  }
  return best?.entry ?? null;
}

/** The workspace's open sessions and how many have a turn in flight.
 * Every candidate counts as open, because Claude Code removes a
 * session's process file when it exits. */
export function tallyWorkspaceSessions(
  candidates: readonly SessionCandidate[]
): { total: number; inProgress: number } {
  return {
    total: candidates.length,
    inProgress: candidates.filter((c) => isTurnInFlight(c.turnState)).length,
  };
}
