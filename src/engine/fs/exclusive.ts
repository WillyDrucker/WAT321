import { closeSync, openSync, statSync } from "node:fs";
import { removeFile } from "./remove";

/** What runs alone is over in a moment, so a marker this old was left by a crash. */
const ABANDONED_MARKER_MS = 10_000;

/**
 * Runs `work` on a shared file for one process at a time, and returns undefined while another one is at
 * it.
 *
 * FRICTION: a rename can't decide between processes. On Windows it succeeds for each one that opened the
 * file before the first of them moved it. Creating a file that mustn't exist succeeds for one.
 */
export function alone<T>(path: string, work: () => T): T | undefined {
  const marker = `${path}.taken`;
  if (!create(marker)) {
    if (!isAbandoned(marker)) return undefined;
    removeFile(marker);
    if (!create(marker)) return undefined;
  }
  try {
    return work();
  } finally {
    removeFile(marker);
  }
}

function create(marker: string): boolean {
  try {
    closeSync(openSync(marker, "wx"));
    return true;
  } catch {
    return false;
  }
}

function isAbandoned(marker: string): boolean {
  try {
    return Date.now() - statSync(marker).mtimeMs > ABANDONED_MARKER_MS;
  } catch {
    return false;
  }
}
