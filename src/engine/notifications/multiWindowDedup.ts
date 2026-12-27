import {
  mkdirSync,
  readdirSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { WAT321_ROOT } from "../wat321Paths";

/**
 * One toast for each finished turn, however many windows see it. The one that creates the turn's file shows
 * it. All workspaces share the folder, since a window without one follows the newest session anywhere.
 */

/** Turns of one session this close together are the same one. The time is the transcript's, since windows
 * look at different moments. */
const DEDUP_BUCKET_MS = 10_000;
/** Longer than the slowest window takes to see a turn. */
const DEDUP_RETENTION_MS = 5 * 60_000;
const DEDUP_DIR_NAME = "fired-notifications";

function dedupDir(): string {
  return join(WAT321_ROOT, DEDUP_DIR_NAME);
}

function ensureDir(): void {
  try {
    mkdirSync(dedupDir(), { recursive: true });
  } catch {
    // no folder, no toast
  }
}

function sanitize(s: string): string {
  return s.replace(/[^a-zA-Z0-9-]/g, "_");
}

/** True for one window only. */
export function tryClaimNotification(
  sessionId: string,
  completionMs: number
): { claimed: boolean; bucket: number } {
  ensureDir();
  const bucket = Math.floor(completionMs / DEDUP_BUCKET_MS) * DEDUP_BUCKET_MS;
  const tag = `${sanitize(sessionId)}-${bucket}`;
  const tagPath = join(dedupDir(), tag);
  let claimed = false;
  try {
    writeFileSync(tagPath, "", { flag: "wx" });
    claimed = true;
  } catch {
    // Another window has it, or nobody knows. A missing toast is better than a second one.
  }
  sweepStale();
  return { claimed, bucket };
}

function sweepStale(): void {
  try {
    const cutoff = Date.now() - DEDUP_RETENTION_MS;
    const files = readdirSync(dedupDir());
    for (const f of files) {
      const full = join(dedupDir(), f);
      try {
        const st = statSync(full);
        if (st.mtimeMs < cutoff) unlinkSync(full);
      } catch {
        // another window did it
      }
    }
  } catch {
    // the next one does it
  }
}
