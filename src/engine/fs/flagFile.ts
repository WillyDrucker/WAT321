import { existsSync, unlinkSync } from "node:fs";
import { writeFileAtomic } from "./atomicWrite";

/**
 * Flag files: a tiny file whose presence is the signal. Its content, an
 * ISO timestamp, matters only where a reader applies a freshness
 * window. Both calls are best-effort and never throw, since a missed
 * flag costs an animation frame or a cancel and must not block real
 * work.
 */

export function setFlag(path: string): void {
  try {
    writeFileAtomic(path, new Date().toISOString());
  } catch {
    // best-effort
  }
}

export function clearFlag(path: string): void {
  try {
    if (existsSync(path)) unlinkSync(path);
  } catch {
    // best-effort
  }
}
