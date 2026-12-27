import { copyFileSync, readFileSync, renameSync } from "node:fs";
import { removeFile } from "./remove";

/**
 * Copies a file in one step, so nobody who starts the target reads half of it. The same bytes are left alone.
 * Windows that copy at the same moment don't trip over each other, since it's the same file they bring.
 */
export function atomicCopy(source: string, target: string): void {
  if (sameBytes(source, target)) return;
  const tmp = `${target}.${process.pid}.tmp`;
  try {
    copyFileSync(source, tmp);
    renameSync(tmp, target);
  } catch (err) {
    removeFile(tmp);
    if (!sameBytes(source, target)) throw err;
  }
}

export function sameBytes(a: string, b: string): boolean {
  try {
    return readFileSync(a).equals(readFileSync(b));
  } catch {
    return false;
  }
}
