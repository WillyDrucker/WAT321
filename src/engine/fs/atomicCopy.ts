import { copyFileSync, readFileSync, renameSync, unlinkSync } from "node:fs";

/**
 * Make `target` a copy of `source` through a temp file and a rename, so
 * a reader never sees a half-copied file. The installers use it for the
 * scripts Claude Code starts with `node <target>`, where a torn script
 * would cost the session its tool until a restart. A target that already
 * holds the same bytes is left untouched. Every open window installs at
 * the same moment, so the temp name carries the process id, and losing
 * the rename to another window's identical copy counts as done.
 */
export function atomicCopy(source: string, target: string): void {
  if (sameBytes(source, target)) return;
  const tmp = `${target}.${process.pid}.tmp`;
  try {
    copyFileSync(source, tmp);
    renameSync(tmp, target);
  } catch (err) {
    try {
      unlinkSync(tmp);
    } catch {
      // the temp file was never written
    }
    if (!sameBytes(source, target)) throw err;
  }
}

function sameBytes(a: string, b: string): boolean {
  try {
    return readFileSync(a).equals(readFileSync(b));
  } catch {
    return false;
  }
}
