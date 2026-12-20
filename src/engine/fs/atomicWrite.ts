import { renameSync, unlinkSync, writeFileSync } from "node:fs";

/**
 * Write a file through a temp file and a rename, so a reader polling
 * the target sees the old content or the new and never a half-written
 * one. The temp name carries the process id, so two windows writing one
 * target never share a temp file. Returns false on any failure, which on
 * Windows includes a rename refused while another process holds the
 * target. A string is written as utf8, a Buffer byte for byte.
 */
export function writeFileAtomic(target: string, content: string | Buffer): boolean {
  const tmp = `${target}.${process.pid}.tmp`;
  try {
    writeFileSync(tmp, content);
    renameSync(tmp, target);
    return true;
  } catch {
    try {
      unlinkSync(tmp);
    } catch {
      // the temp file was never written
    }
    return false;
  }
}
