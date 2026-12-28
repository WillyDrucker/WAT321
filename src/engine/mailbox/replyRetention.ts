import { mkdirSync, readdirSync, renameSync, statSync } from "node:fs";
import { join } from "node:path";
import { removeFile } from "../fs/remove";
import type { MailFolders } from "./mailFolders";

/** How long a reply waits for somebody to collect it. The next question to Codex brings along what is
 * still waiting, and a reply from days ago would only be in the way. */
const UNCOLLECTED_MS = 24 * 60 * 60_000;
/** Nothing reads a delivered reply back. The newest are kept for the user to look up. */
const KEPT_DELIVERED = 30;

/** Keeps one backend's replies from piling up. */
export function tidyReplies({ replies, delivered }: MailFolders): void {
  for (const { path, name, mtimeMs } of filesIn(replies)) {
    if (Date.now() - mtimeMs < UNCOLLECTED_MS) continue;
    if (!name.endsWith(".md")) {
      // A marker or half a file, left by a crash.
      removeFile(path);
      continue;
    }
    try {
      mkdirSync(delivered, { recursive: true });
      renameSync(path, join(delivered, name));
    } catch {
      // it's still there next time
    }
  }
  const newestFirst = filesIn(delivered).sort((a, b) => b.mtimeMs - a.mtimeMs);
  for (const { path } of newestFirst.slice(KEPT_DELIVERED)) removeFile(path);
}

function filesIn(dir: string): { path: string; name: string; mtimeMs: number }[] {
  try {
    return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
      if (!entry.isFile()) return [];
      const path = join(dir, entry.name);
      try {
        return [{ path, name: entry.name, mtimeMs: statSync(path).mtimeMs }];
      } catch {
        return [];
      }
    });
  } catch {
    return [];
  }
}
