import {
  existsSync,
  mkdirSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  unlinkSync,
} from "node:fs";
import { basename, dirname, join } from "node:path";
import { RETURNING_FLAG_MS, type BridgeTarget } from "../bridgeTypes";
import { writeFileAtomic } from "../fs/atomicWrite";
import { releaseClaim, tryAcquireClaim } from "../fs/claimFile";
import { EPIC_HANDSHAKE_DIR } from "../wat321Paths";
import { workspaceHash } from "../workspaceHash";
import {
  buildInboundEnvelope,
  readEnvelope,
  type Envelope,
} from "../inbox/envelope";
import { sentDir } from "../inbox/inboxPaths";
import { REPLY_RETRY_WAITS_MS, writeInbound } from "../inbox/inboxWriter";

/**
 * Envelope-side disk work for `OutboundWatcher`. Every function is
 * best-effort and catches its own failure, since one failed write must
 * not stop the watcher. The next poll or the next session's sweep
 * retries.
 */

/** A prompt this old at startup was left by an earlier session. */
const STALE_OUTBOUND_MS = 5 * 60_000;

/** How long a prompt's claim holds without a restamp. A window that
 * exited loses its claim at once, so this covers only a holder whose
 * process cannot be checked. */
export const PROMPT_CLAIM_TTL_MS = 30 * 60_000;

/** The claim a window takes before it runs or retires a prompt, so a
 * second window on the same workspace leaves that prompt alone. */
export function promptClaimPath(outboundPath: string): string {
  return `${outboundPath}.claim`;
}

/** Raise the workspace's returning flag for `RETURNING_FLAG_MS`, so a
 * fire-and-forget reply plays the return beat a Codex reply plays. The
 * timer is unref'd so shutdown does not wait on it. */
export function writeReturningFlag(workspacePath: string): void {
  try {
    const wsHash = workspaceHash(workspacePath);
    const path = join(EPIC_HANDSHAKE_DIR, `returning.${wsHash}.flag`);
    if (!existsSync(EPIC_HANDSHAKE_DIR)) {
      mkdirSync(EPIC_HANDSHAKE_DIR, { recursive: true });
    }
    writeFileAtomic(path, new Date().toISOString());
    const t = setTimeout(() => {
      try {
        if (existsSync(path)) unlinkSync(path);
      } catch {
        // best-effort
      }
    }, RETURNING_FLAG_MS);
    t.unref?.();
  } catch {
    // missed flag write costs one animation frame
  }
}

/** Move a handled prompt into `sent/` under its own name, or delete it
 * when the move fails. True once the prompt has left the folder. */
function moveOutboundToSent(target: BridgeTarget, outboundPath: string, workspacePath: string): boolean {
  try {
    const sent = join(sentDir(target, workspacePath), `outbound.${basename(outboundPath)}`);
    const sentParent = dirname(sent);
    if (!existsSync(sentParent)) mkdirSync(sentParent, { recursive: true });
    renameSync(outboundPath, sent);
    return true;
  } catch {
    try {
      unlinkSync(outboundPath);
      return true;
    } catch {
      return !existsSync(outboundPath);
    }
  }
}

/** Beside a handled prompt the folder could not let go of. */
function doneMarkerPath(outboundPath: string): string {
  return `${outboundPath}.done`;
}

/** Retire a handled prompt so no window runs it again. Constraint: on
 * Windows a file another program holds open can be neither moved nor
 * deleted, so a prompt that stays gets a done marker instead, and a
 * later poll retires it. */
export function retirePrompt(target: BridgeTarget, outboundPath: string, workspacePath: string): void {
  if (moveOutboundToSent(target, outboundPath, workspacePath)) return;
  writeFileAtomic(doneMarkerPath(outboundPath), new Date().toISOString());
}

/** True for a prompt already handled whose file stayed behind. Each
 * call tries to retire it again and clears the marker once it is gone. */
export function isHandledPrompt(target: BridgeTarget, outboundPath: string, workspacePath: string): boolean {
  const marker = doneMarkerPath(outboundPath);
  if (!existsSync(marker)) return false;
  if (moveOutboundToSent(target, outboundPath, workspacePath)) rmSync(marker, { force: true });
  return true;
}

/** The reply to a dispatch VS Code closed on, so the caller sees an
 * outcome instead of a reply that never comes. */
export function shutdownReply(envelope: Envelope, workspacePath: string): Envelope {
  return buildInboundEnvelope({
    target: envelope.target,
    body:
      `[Dispatch cancelled by VS Code shutdown.]\n\nThis fire-and-forget dispatch to ${
        envelope.alias || envelope.target
      } was in flight when VS Code closed. The backend may or may not have completed it, and the bridge captured no reply.`,
    replyToId: envelope.id,
    workspacePath,
    alias: envelope.alias,
    error: true,
  });
}

/** Startup sweep of `dirs`, the watcher's own dispatch folders. A
 * prompt past the stale cutoff is answered as abandoned and retired
 * instead of being run now, unless a live window holds it. Returns the
 * answers the inbox refused, for `redeliverNotices`. */
export function sweepStaleOutboundEnvelopes(
  workspacePath: string,
  dirs: { target: BridgeTarget; dir: string }[]
): Envelope[] {
  const cutoff = Date.now() - STALE_OUTBOUND_MS;
  const refused: Envelope[] = [];

  for (const { target, dir } of dirs) {
    let filenames: string[];
    try {
      filenames = readdirSync(dir).filter((f) => f.endsWith(".md"));
    } catch {
      continue;
    }
    for (const filename of filenames) {
      const fullPath = join(dir, filename);
      let mtimeMs = 0;
      try {
        mtimeMs = statSync(fullPath).mtimeMs;
      } catch {
        continue;
      }
      if (mtimeMs > cutoff || isHandledPrompt(target, fullPath, workspacePath)) continue;
      const claimPath = promptClaimPath(fullPath);
      if (!tryAcquireClaim(claimPath, PROMPT_CLAIM_TTL_MS)) continue;
      const env = readEnvelope(fullPath);
      if (env !== null) {
        const reply = buildInboundEnvelope({
          target,
          body:
            `[Dispatch abandoned from previous session.]\n\nThis fire-and-forget dispatch to ${
              env.alias || env.target
            } was queued ${Math.round(
              (Date.now() - mtimeMs) / 60_000
            )} minute(s) ago but never completed. The previous VS Code session ended before the backend replied, and this envelope was retired during startup cleanup.`,
          replyToId: env.id,
          workspacePath,
          alias: env.alias,
          error: true,
        });
        if (writeInbound(reply, workspacePath) === null) refused.push(reply);
      }
      retirePrompt(target, fullPath, workspacePath);
      releaseClaim(claimPath);
    }
  }
  return refused;
}

/** Tries the abandoned notices the inbox refused again, on the reply
 * schedule. Their prompts are retired already, so none of them runs.
 * Resolves with how many the inbox still refused. */
export async function redeliverNotices(notices: Envelope[], workspacePath: string): Promise<number> {
  let pending = notices;
  for (const waitMs of REPLY_RETRY_WAITS_MS) {
    if (pending.length === 0) break;
    await new Promise<void>((resolve) => {
      setTimeout(resolve, waitMs).unref?.();
    });
    pending = pending.filter((notice) => writeInbound(notice, workspacePath) === null);
  }
  return pending.length;
}
