import { readdirSync, statSync } from "node:fs";
import { basename, join } from "node:path";
import { samePath } from "../engine/fs/pathIdentity";
import { CLAUDE_PROJECTS_DIR, claudeProjectKey } from "../shared/providers/claude/claudeHome";
import { parseCwd } from "./transcriptParsers";

/**
 * The transcript to show when no live session matches the workspace:
 * the newest `.jsonl` recorded in the workspace itself. Constraint:
 * only a window with no folder open falls back to the newest transcript
 * of any project. With a folder open, that fallback would show another
 * project's tokens, label, and turn state under this one.
 */

export interface LastKnownTranscript {
  sessionId: string;
  path: string;
  mtime: number;
  /** The cwd the transcript was recorded in, which labels the widget
   * with the transcript's own project. "" when it names none. */
  cwd: string;
}

export function findLastKnownTranscript(
  workspacePath: string
): LastKnownTranscript | null {
  return workspacePath !== ""
    ? newestInWorkspaceFolder(workspacePath)
    : newestAcrossProjects();
}

/** The newest transcript in the workspace's project folder, matched
 * without regard to case. Constraint: two paths can sanitize to one
 * folder key, so a transcript counts only when its own cwd is the
 * workspace by the strict platform rule. A subfolder's session has its
 * own key, and a transcript naming no cwd is passed over. */
function newestInWorkspaceFolder(workspacePath: string): LastKnownTranscript | null {
  const wanted = claudeProjectKey(workspacePath).toLowerCase();
  let folders: string[];
  try {
    folders = readdirSync(CLAUDE_PROJECTS_DIR);
  } catch {
    return null;
  }
  const folder = folders.find((name) => name.toLowerCase() === wanted);
  if (folder === undefined) return null;
  for (const transcript of transcriptsNewestFirst(join(CLAUDE_PROJECTS_DIR, folder))) {
    const cwd = parseCwd(transcript.path);
    if (cwd && samePath(cwd, workspacePath)) return { ...transcript, cwd };
  }
  return null;
}

/** The newest transcript of any project. */
function newestAcrossProjects(): LastKnownTranscript | null {
  let folders: string[];
  try {
    folders = readdirSync(CLAUDE_PROJECTS_DIR);
  } catch {
    return null;
  }

  let best: LastKnownTranscript | null = null;
  for (const name of folders) {
    const full = join(CLAUDE_PROJECTS_DIR, name);
    try {
      if (!statSync(full).isDirectory()) continue;
    } catch {
      continue;
    }
    const candidate = newestIn(full);
    if (candidate && (!best || candidate.mtime > best.mtime)) {
      best = candidate;
    }
  }
  return best;
}

/** The newest `.jsonl` of one folder, or null when it has none. */
function newestIn(dir: string): LastKnownTranscript | null {
  const newest = transcriptsNewestFirst(dir)[0];
  return newest === undefined ? null : { ...newest, cwd: parseCwd(newest.path) ?? "" };
}

/** The `.jsonl` files of one folder, newest first. A file that cannot
 * be stat'ed is passed over. */
function transcriptsNewestFirst(dir: string): Omit<LastKnownTranscript, "cwd">[] {
  let files: string[];
  try {
    files = readdirSync(dir).filter((f) => f.endsWith(".jsonl"));
  } catch {
    return [];
  }
  const found: Omit<LastKnownTranscript, "cwd">[] = [];
  for (const file of files) {
    const path = join(dir, file);
    try {
      found.push({ sessionId: basename(path, ".jsonl"), path, mtime: statSync(path).mtimeMs });
    } catch {
      // passed over
    }
  }
  return found.sort((a, b) => b.mtime - a.mtime);
}
