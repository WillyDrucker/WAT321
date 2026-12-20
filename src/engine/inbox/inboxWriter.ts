import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { writeFileAtomic } from "../fs/atomicWrite";
import { serializeEnvelope, type Envelope } from "./envelope";
import { inboundDir } from "./inboxPaths";

/**
 * Writes a reply envelope, from a backend to Claude, into its inbox and
 * returns its path, or null when the inbox refused it. The write is
 * atomic, so the MCP runtime's poll and the inbox coordinator's watcher
 * never pick up a half-written file. Outbound envelopes are the MCP
 * runtime's to write, with its own writer to the same contract.
 */

/** The wait before each further try at a reply an inbox refused. A
 * reply is the only copy of its turn's answer and the turn cannot be
 * run again, so a refusal is waited out before the reply is given up. */
export const REPLY_RETRY_WAITS_MS: readonly number[] = [1_000, 5_000, 15_000];

export function writeInbound(env: Envelope, workspacePath: string | null): string | null {
  const dir = inboundDir(env.target, workspacePath);
  const path = join(dir, `${env.id}.md`);
  const text = serializeEnvelope(env);
  // The folder is made again before each try: a reset can remove it
  // while a turn runs.
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      mkdirSync(dir, { recursive: true });
    } catch {
      continue;
    }
    if (writeFileAtomic(path, text)) return path;
  }
  return null;
}
