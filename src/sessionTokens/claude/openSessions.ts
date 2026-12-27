import { readdirSync, type Stats, statSync } from "node:fs";
import { join } from "node:path";
import { isSameWorkspaceTree } from "../../engine/fs/pathIdentity";
import { numberIn, readJsonObject, textIn } from "../../engine/json";
import { CLAUDE_PROJECTS_DIR, CLAUDE_SESSIONS_DIR, claudeProjectKey } from "../../shared/providers/claude/claudeHome";
import { isTurnInFlight, type TurnReading, UNREAD_TURN } from "../service/turnState";
import type { TranscriptTails } from "./transcriptTails";

/** A Claude Code that runs in the project, and its session. */
export interface OpenSession {
  pid: number;
  sessionId: string;
  /** Where it was started. It stays when the session goes to another folder. */
  cwd: string;
  /** What it runs in, such as `claude-vscode` or `cli`. */
  entrypoint: string | null;
  /** When the user last typed into it. 0 before they did, and in a script. */
  promptedAt: number;
  transcriptPath: string;
  /** Of its file, or of its first prompt while there's no file yet. */
  mtime: number;
  turn: TurnReading;
}

/** All that are open in the project's folder, in one above it or in one below. FRICTION: the editor keeps a
 * Claude Code running for an empty tab. Without a file and a prompt it's no session. */
export function readOpenSessions(workspacePath: string, tails: TranscriptTails): OpenSession[] {
  tails.beginLook();
  const sessions = processFiles().flatMap((path): OpenSession[] => {
    const file = readJsonObject(path);
    const pid = numberIn(file, "pid");
    const sessionId = textIn(file, "sessionId");
    const cwd = textIn(file, "cwd");
    if (pid === null || sessionId === null || cwd === null || !isSameWorkspaceTree(workspacePath, cwd)) return [];
    const promptedAt = numberIn(file, "promptedAt");
    const transcriptPath = join(CLAUDE_PROJECTS_DIR, claudeProjectKey(cwd), `${sessionId}.jsonl`);
    const transcript = statOf(transcriptPath);
    const mtime = transcript?.mtimeMs ?? promptedAt;
    if (mtime === null) return [];
    const turn = transcript === null ? UNREAD_TURN : tails.turnOf(transcriptPath, transcript);
    const entrypoint = textIn(file, "entrypoint");
    return [{ pid, sessionId, cwd, entrypoint, promptedAt: promptedAt ?? 0, transcriptPath, mtime, turn }];
  });
  tails.keepOnly(sessions.map((session) => session.transcriptPath));
  return sessions;
}

/** Claude Code takes its file away when it ends, so every one counts. */
export function countOpen(sessions: readonly OpenSession[]): { total: number; inProgress: number } {
  return { total: sessions.length, inProgress: sessions.filter(({ turn }) => isTurnInFlight(turn.kind)).length };
}

function processFiles(): string[] {
  try {
    return readdirSync(CLAUDE_SESSIONS_DIR)
      .filter((name) => name.endsWith(".json"))
      .map((name) => join(CLAUDE_SESSIONS_DIR, name));
  } catch {
    return [];
  }
}

function statOf(path: string): Stats | null {
  try {
    return statSync(path);
  } catch {
    return null;
  }
}
