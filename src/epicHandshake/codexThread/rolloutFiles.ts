import { existsSync, readdirSync, type Dirent } from "node:fs";
import { basename, join } from "node:path";
import { CODEX_SESSIONS_DIR } from "../../shared/providers/codex/codexHome";

/**
 * Finds the files that Codex keeps its sessions in, by the id in their name. The newest one of a project
 * could be a session the user has open in Codex itself.
 */

/** A folder that can't be read is passed over. */
export function* walkRolloutFiles(): Generator<string> {
  if (!existsSync(CODEX_SESSIONS_DIR)) return;
  const stack: string[] = [CODEX_SESSIONS_DIR];
  while (stack.length > 0) {
    const dir = stack.pop();
    if (dir === undefined) break;
    let entries: Dirent[];
    try {
      entries = readdirSync(dir, { withFileTypes: true });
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

export function findRolloutPath(threadId: string): string | null {
  for (const p of walkRolloutFiles()) {
    if (basename(p).includes(threadId)) return p;
  }
  return null;
}

/** The same for many ids, with one walk through the folder. */
export function rolloutPathFinder(): (threadId: string) => string | null {
  const files = [...walkRolloutFiles()].map((path) => ({ path, name: basename(path) }));
  return (threadId) => files.find((f) => f.name.includes(threadId))?.path ?? null;
}
