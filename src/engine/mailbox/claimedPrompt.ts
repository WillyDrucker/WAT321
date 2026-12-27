import { existsSync } from "node:fs";
import { writeFileAtomic } from "../fs/atomicWrite";
import { claimHolder, refreshClaim, releaseClaim, tryAcquireClaim } from "../fs/claimFile";
import { removeFile } from "../fs/remove";

/** How long a claim holds without a restamp. A window that has exited loses its claims at once, so this
 * only counts for a holder on another machine. */
const CLAIM_TTL_MS = 30 * 60_000;
/** A turn can outlast that, so its window restamps the claim. */
const RESTAMP_MS = 5 * 60_000;
const RETIRE_RETRY_MS = 30_000;

/**
 * A prompt in the mailbox that this window holds, so no other window on the workspace runs it. It ends
 * with `retire` once it's answered, or with `release` when it's left for later.
 */
export class ClaimedPrompt {
  private readonly restamp: ReturnType<typeof setInterval>;

  private constructor(readonly path: string) {
    this.restamp = setInterval(() => refreshClaim(claimOf(path)), RESTAMP_MS);
    this.restamp.unref();
  }

  /** Whether a window that's still there has it. */
  static isHeld(path: string): boolean {
    return claimHolder(claimOf(path), CLAIM_TTL_MS) !== "none";
  }

  /** Null for a prompt another window holds, and for one that was answered already. */
  static take(path: string): ClaimedPrompt | null {
    if (!tryAcquireClaim(claimOf(path), CLAIM_TTL_MS)) return null;
    const prompt = new ClaimedPrompt(path);
    // Asked under the claim, since the window that just let go of it may have answered the prompt.
    if (existsSync(path) && !existsSync(answeredMarkerOf(path))) return prompt;
    prompt.retire();
    return null;
  }

  /** Takes an answered prompt out of the mailbox for good.
   * FRICTION: on Windows a file another program holds open can't be deleted. A marker beside it says
   * then that it's answered, and if not even that can be written, the claim stays until one works. */
  retire(): void {
    const marker = answeredMarkerOf(this.path);
    if (remove(this.path)) {
      remove(marker);
    } else if (!existsSync(marker) && !writeFileAtomic(marker, new Date().toISOString())) {
      setTimeout(() => this.retire(), RETIRE_RETRY_MS).unref();
      return;
    }
    this.release();
  }

  release(): void {
    clearInterval(this.restamp);
    releaseClaim(claimOf(this.path));
  }
}

function claimOf(path: string): string {
  return `${path}.claim`;
}

function answeredMarkerOf(path: string): string {
  return `${path}.done`;
}

/** True once the file is gone, whoever removed it. */
function remove(path: string): boolean {
  return removeFile(path) || !existsSync(path);
}
