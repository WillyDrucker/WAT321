import { existsSync, readdirSync, type Dirent } from "node:fs";
import { basename, join } from "node:path";
import { readFirstLine } from "../../engine/fs/fileReaders";
import { CODEX_SESSIONS_DIR } from "../../shared/providers/codex/codexHome";

/**
 * Finds Codex rollout files and reads whose they are. A rollout is
 * found by the thread id in its file name, never by newest-in-workspace,
 * which could be a session the user runs in Codex's own TUI. Read-only:
 * nothing here changes Codex's files.
 */

/** Every file under Codex's sessions folder, depth-first. Best-effort:
 * a directory that cannot be read is skipped. */
export function* walkRolloutFiles(): Generator<string> {
  if (!existsSync(CODEX_SESSIONS_DIR)) return;
  const stack: string[] = [CODEX_SESSIONS_DIR];
  while (stack.length > 0) {
    const dir = stack.pop();
    if (dir === undefined) break;
    let entries: Dirent[];
    try {
      entries = readdirSync(dir, { withFileTypes: true }) as Dirent[];
    } catch {
      continue;
    }
    for (const e of entries) {
      const p = join(dir, e.name);
      if (e.isDirectory()) stack.push(p);
      else yield p;
    }
  }
}

/** The rollout whose file name carries `threadId`, or null. */
export function findRolloutPath(threadId: string): string | null {
  for (const p of walkRolloutFiles()) {
    if (basename(p).includes(threadId)) return p;
  }
  return null;
}

/** `findRolloutPath` over one snapshot of the sessions folder, for a
 * caller that looks up many threads and would otherwise walk the tree
 * once per thread. */
export function rolloutPathFinder(): (threadId: string) => string | null {
  const files = [...walkRolloutFiles()].map((path) => ({ path, name: basename(path) }));
  return (threadId) => files.find((f) => f.name.includes(threadId))?.path ?? null;
}

/** The working directory a rollout's header records, or null when it
 * cannot be read. Proves which workspace a session belongs to: a thread
 * name carries only the folder's base name, and two workspaces can
 * share one. Callers treat null as "not ours". */
export function readRolloutCwd(rolloutPath: string): string | null {
  // The header line runs to tens of kilobytes, so it is read whole
  // up to its newline. A fixed-size read would cut it mid-object.
  const firstLine = readFirstLine(rolloutPath);
  if (firstLine === null) return null;
  try {
    const entry = JSON.parse(firstLine) as {
      type?: string;
      payload?: { cwd?: unknown };
    };
    if (entry.type !== "session_meta") return null;
    const cwd = entry.payload?.cwd;
    return typeof cwd === "string" ? cwd : null;
  } catch {
    return null;
  }
}
