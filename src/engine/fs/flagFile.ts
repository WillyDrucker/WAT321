import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { writeFileAtomic } from "./atomicWrite";
import { removeFile } from "./remove";

/** A file that says something by being there. It holds the time it was made, for readers that only count a
 * fresh one. A flag that can't be written costs a blink or a cancel, so nothing fails over it. */
export function setFlag(path: string): void {
  try {
    mkdirSync(dirname(path), { recursive: true });
  } catch {
    return;
  }
  writeFileAtomic(path, new Date().toISOString());
}

export function clearFlag(path: string): void {
  removeFile(path);
}
