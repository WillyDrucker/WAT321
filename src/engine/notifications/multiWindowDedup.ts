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
 * One toast per completion across VS Code windows. Each window that
 * sees a completion races to create the same tag file, and the
 * exclusive create picks one winner. The tag folder is global on
 * purpose: a window with no folder open falls back to the newest
 * transcript anywhere, so windows on different workspaces can see the
 * same completion, and a per-workspace folder would hide their claims
 * from each other. A session id is unique on its own.
 */

/** Two observations inside one bucket are the same completion. Callers
 * MUST pass the completion's own time, read off the transcript, never
 * the observing window's clock: windows poll on their own cadence and
 * can see one completion many seconds apart. */
const DEDUP_BUCKET_MS = 10_000;
/** A tag older than this is removed by the next claim's sweep. */
const DEDUP_RETENTION_MS = 60_000;
const DEDUP_DIR_NAME = "fired-notifications";

function dedupDir(): string {
  return join(WAT321_ROOT, DEDUP_DIR_NAME);
}

function ensureDir(): void {
  try {
    mkdirSync(dedupDir(), { recursive: true });
  } catch {
    // best-effort
  }
}

/** A session id made safe as a file name, whatever shape it has. */
function sanitize(s: string): string {
  return s.replace(/[^a-zA-Z0-9-]/g, "_");
}

/** Claim the toast for this session's completion. True for exactly one
 * window per bucket. */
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
    // Another window holds the claim, or the write failed. Either way
    // ownership is unproven, and a missing toast beats a duplicate.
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
        // best-effort
      }
    }
  } catch {
    // best-effort
  }
}
