import { appendFileSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { bridgeStateDir, ensureDir } from "./wat321Paths.mjs";

/**
 * Best-effort trace log for the bridge runtime at
 * `<bridgeStateDir>/channel.log`, kept under a size cap so a runaway
 * loop cannot fill the disk. Never throws into the MCP loop. An event
 * tap failure is silent in the dispatch path, so its `events` lines are
 * the only sign of why live tokens fell back to elapsed seconds.
 */

const LOG_PATH = join(bridgeStateDir(), "channel.log");
const LOG_MAX_BYTES = 50_000;
/** What a trim keeps. Half the cap, so the file is rewritten once per
 * half cap of new lines and not on every line past it. */
const LOG_KEEP_BYTES = LOG_MAX_BYTES / 2;
const NEWLINE = 0x0a;

export function log(level, message) {
  try {
    ensureDir(bridgeStateDir());
    appendFileSync(LOG_PATH, `[${new Date().toISOString()}] [${level}] ${message}\n`);
    if (statSync(LOG_PATH).size > LOG_MAX_BYTES) {
      // Cut by bytes, then from the first whole line, so the cut never
      // lands inside a character.
      const bytes = readFileSync(LOG_PATH);
      const kept = bytes.subarray(bytes.length - LOG_KEEP_BYTES);
      writeFileSync(LOG_PATH, kept.subarray(kept.indexOf(NEWLINE) + 1));
    }
  } catch {
    // best-effort
  }
}
