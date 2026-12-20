import { appendFileSync, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

/**
 * Append a line to a log kept under a size cap. The append is a plain
 * one, so several windows can share a log and interleave at line
 * boundaries. Past the cap the file is cut back to its newer half, by
 * bytes, which makes a trim one rewrite per half cap of new lines.
 * Best-effort: a write that fails is dropped. Constraint: a line
 * another window appends while a trim rewrites the file can be lost.
 */
export function appendBoundedLog(path: string, line: string, maxBytes: number): void {
  try {
    const dir = dirname(path);
    if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
    appendFileSync(path, line);
    if (statSync(path).size <= maxBytes) return;
    const all = readFileSync(path);
    const newerHalf = all.subarray(all.length - Math.floor(maxBytes / 2));
    // The cut lands inside a line, which goes with the older half.
    writeFileSync(path, newerHalf.subarray(newerHalf.indexOf(0x0a) + 1));
  } catch {
    // best-effort
  }
}
