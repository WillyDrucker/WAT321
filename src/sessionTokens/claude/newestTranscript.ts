import { readdirSync, statSync } from "node:fs";
import { basename, join } from "node:path";
import { samePath } from "../../engine/fs/pathIdentity";
import { CLAUDE_PROJECTS_DIR, claudeProjectKey } from "../../shared/providers/claude/claudeHome";
import { parseCwd } from "./transcriptParsers";

export interface Transcript {
  sessionId: string;
  path: string;
  mtime: number;
  /** The folder its session was in, or null when it doesn't say. */
  cwd: string | null;
}

/** The project's newest session, for when none is open. Only a window with no folder shows one of any
 * project, or else another project's tokens would stand under this one. */
export function findNewestTranscript(workspacePath: string): Transcript | null {
  const folders = namesIn(CLAUDE_PROJECTS_DIR);
  if (workspacePath === "") {
    const newest = folders.flatMap((folder) => transcriptsIn(folder).slice(0, 1)).sort(byAge)[0];
    return newest === undefined ? null : { ...newest, cwd: parseCwd(newest.path) };
  }
  const key = claudeProjectKey(workspacePath).toLowerCase();
  const folder = folders.find((name) => name.toLowerCase() === key);
  if (folder === undefined) return null;
  // FRICTION: two projects can share a folder, since every sign in a path becomes a dash. So the session
  // itself has to say that it was here.
  for (const transcript of transcriptsIn(folder)) {
    const cwd = parseCwd(transcript.path);
    if (cwd !== null && samePath(cwd, workspacePath)) return { ...transcript, cwd };
  }
  return null;
}

const byAge = (a: { mtime: number }, b: { mtime: number }): number => b.mtime - a.mtime;

/** The newest first. */
function transcriptsIn(folder: string): Omit<Transcript, "cwd">[] {
  return namesIn(join(CLAUDE_PROJECTS_DIR, folder))
    .filter((name) => name.endsWith(".jsonl"))
    .flatMap((name) => {
      const path = join(CLAUDE_PROJECTS_DIR, folder, name);
      try {
        return [{ sessionId: basename(name, ".jsonl"), path, mtime: statSync(path).mtimeMs }];
      } catch {
        return [];
      }
    })
    .sort(byAge);
}

/** Empty for what's no folder, or can't be read. */
function namesIn(folder: string): string[] {
  try {
    return readdirSync(folder);
  } catch {
    return [];
  }
}
