import { appendFileSync, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

/**
 * Adds a line to a log that several windows may share. Past `maxBytes` its older half goes. FRICTION: a line
 * another window adds in that very moment can be lost.
 */
export function appendBoundedLog(path: string, line: string, maxBytes: number): void {
  try {
    const dir = dirname(path);
    if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
    appendFileSync(path, line);
    if (statSync(path).size <= maxBytes) return;
    const all = readFileSync(path);
    const newerHalf = all.subarray(all.length - Math.floor(maxBytes / 2));
    // It begins in the middle of a line.
    writeFileSync(path, newerHalf.subarray(newerHalf.indexOf(0x0a) + 1));
  } catch {
    // a line less
  }
}
