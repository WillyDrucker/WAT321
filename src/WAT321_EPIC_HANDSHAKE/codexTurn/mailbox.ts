import { existsSync, mkdirSync, readdirSync, renameSync, statSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { REPLY_RETRY_WAITS_MS } from "../../engine/inbox/inboxWriter";
import type { EpicHandshakeLogger } from "../epicHandshakeLogger";
import { writeEnvelopeAtomic, type Envelope } from "./envelope";

/**
 * One workspace's Codex mail folders: a reply goes into `inbox/claude/`,
 * a handled prompt moves to `sent/codex/` and is deleted once old, and
 * a reply nobody collected leaves the inbox for the archive after a
 * longer wait, so a user who walked away does not come back to
 * unbounded mail. Nothing here throws.
 */

const SENT_TTL_MS = 5 * 60 * 1000;
const STALE_INBOX_TTL_MS = 60 * 60 * 1000;

/** Delete handled prompts past `SENT_TTL_MS`, then archive replies
 * past `STALE_INBOX_TTL_MS`. */
export function sweepMailbox(opts: {
  sentCodex: string;
  inboxClaude: string;
  sentClaude: string;
  logger: EpicHandshakeLogger;
}): void {
  try {
    const cutoff = Date.now() - SENT_TTL_MS;
    if (existsSync(opts.sentCodex)) {
      for (const f of readdirSync(opts.sentCodex)) {
        const p = join(opts.sentCodex, f);
        try {
          const st = statSync(p);
          if (st.mtimeMs < cutoff) unlinkSync(p);
        } catch {
          // best-effort
        }
      }
    }
  } catch {
    // best-effort
  }
  sweepStaleInboxMail(opts);
}

/** Move replies older than `STALE_INBOX_TTL_MS` out of the inbox and
 * into the archive. A floor only: the next bridge call or the status
 * bar menu normally collects a pending reply long before this. */
function sweepStaleInboxMail(opts: {
  inboxClaude: string;
  sentClaude: string;
  logger: EpicHandshakeLogger;
}): void {
  try {
    if (!existsSync(opts.inboxClaude)) return;
    const cutoff = Date.now() - STALE_INBOX_TTL_MS;
    for (const f of readdirSync(opts.inboxClaude)) {
      if (!f.endsWith(".md")) continue;
      const src = join(opts.inboxClaude, f);
      try {
        const st = statSync(src);
        if (st.mtimeMs >= cutoff) continue;
        if (!existsSync(opts.sentClaude)) {
          mkdirSync(opts.sentClaude, { recursive: true });
        }
        renameSync(src, join(opts.sentClaude, f));
        opts.logger.info(`swept stale late reply ${f}`);
      } catch {
        // best-effort
      }
    }
  } catch {
    // best-effort
  }
}

/** Write a reply into the Claude inbox, and report whether it landed.
 * It is the only copy of the turn's answer outside Codex's own history,
 * so a refused write is tried again after each wait, with the folder
 * made again first. */
export async function deliverReply(
  inboxClaude: string,
  reply: Envelope,
  logger: EpicHandshakeLogger
): Promise<boolean> {
  const path = join(inboxClaude, `${reply.id}.md`);
  for (const waitMs of [0, ...REPLY_RETRY_WAITS_MS]) {
    if (waitMs > 0) await new Promise((resolve) => setTimeout(resolve, waitMs));
    try {
      mkdirSync(inboxClaude, { recursive: true });
    } catch {
      // the write reports the failure
    }
    if (writeEnvelopeAtomic(path, reply)) {
      logger.info(`reply written ${reply.id} chain=${reply.chainId} iter=${reply.iteration}`);
      return true;
    }
  }
  logger.error(
    `reply ${reply.id} could not be written to the Claude inbox (chain=${reply.chainId}), so the caller's wait ends unanswered`
  );
  return false;
}

/** Move a handled envelope into `sentDir`. Deletes it when the move
 * fails, since an envelope left in the inbox would run again. */
export function moveToSent(srcPath: string, sentDir: string): void {
  const filename = srcPath.split(/[\\/]/).pop() || "";
  const dest = join(sentDir, filename);
  try {
    renameSync(srcPath, dest);
  } catch {
    try {
      unlinkSync(srcPath);
    } catch {
      // best-effort
    }
  }
}
