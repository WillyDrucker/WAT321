import { realpathSync, renameSync, statSync, writeFileSync } from "node:fs";
import { removeFile } from "./remove";

/**
 * Writes a file in one step: whoever reads it gets the old text or the new one, never half of it. False when
 * it failed, which on Windows happens while another program holds the target open.
 */
export function writeFileAtomic(target: string, content: string | Buffer): boolean {
  const { path, mode } = placeOf(target);
  const tmp = `${path}.${process.pid}.tmp`;
  try {
    writeFileSync(tmp, content, { mode });
    renameSync(tmp, path);
    return true;
  } catch {
    removeFile(tmp);
    return false;
  }
}

/** Some of these files are the user's own. A link into a folder of dotfiles stays a link, and a file with keys
 * in it that nobody else may read stays that way. */
function placeOf(target: string): { path: string; mode?: number } {
  try {
    const path = realpathSync(target);
    return { path, mode: statSync(path).mode & 0o777 };
  } catch {
    return { path: target };
  }
}
