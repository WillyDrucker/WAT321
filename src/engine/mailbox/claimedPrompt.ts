import { existsSync } from "node:fs";
import { writeFileAtomic } from "../fs/atomicWrite";
import { claimHolder, refreshClaim, releaseClaim, tryAcquireClaim } from "../fs/claimFile";
import { removeFile } from "../fs/remove";

/** How long a claim holds without a restamp. A window that has exited loses its claims at once, so this is for
 * one on another machine. It's long, since a PC can sleep through the night in the middle of a turn. */
const CLAIM_TTL_MS = 12 * 60 * 60_000;
/** A turn can outlast that, so its window restamps the claim. Older versions give a claim half an hour. */
const RESTAMP_MS = 5 * 60_000;
const RETIRE_RETRY_MS = 5_000;

/**
 * A prompt in the mailbox that this window holds, so no other window on the workspace runs it. It ends
 * with `retire` once it's answered, or with `release` when it's left for later.
 */
export class ClaimedPrompt {
  private readonly restamp: ReturnType<typeof setInterval>;

  /** `wasBegun` is for one that a window ran before it crashed. Some of the work can be done. */
  private constructor(
    readonly path: string,
    readonly wasBegun: boolean
  ) {
    this.restamp = setInterval(() => refreshClaim(claimOf(path)), RESTAMP_MS);
    this.restamp.unref();
  }

  /** Whether a window that's still there has it. */
  static isHeld(path: string): boolean {
    return claimHolder(claimOf(path), CLAIM_TTL_MS) !== "none";
  }

  /** Whether a window has it or had it. */
  static wasTaken(path: string): boolean {
    return existsSync(claimOf(path));
  }

  static isAnswered(path: string): boolean {
    return existsSync(answeredMarkerOf(path));
  }

  /** Null for a prompt another window holds, and for one that was answered already. */
  static take(path: string): ClaimedPrompt | null {
    const claim = tryAcquireClaim(claimOf(path), CLAIM_TTL_MS);
    if (claim === null) return null;
    const prompt = new ClaimedPrompt(path, claim === "abandoned");
    // Asked under the claim, since the window that just let go of it may have answered the prompt.
    if (existsSync(path) && !ClaimedPrompt.isAnswered(path)) return prompt;
    prompt.retire();
    return null;
  }

  /** Takes an answered prompt out of the mailbox for good.
   * FRICTION: on Windows a file another program holds open can't be deleted. The claim stays until it can,
   * since that's all an older window goes by. A marker says so to the next window, in case this one ends. */
  retire(): void {
    if (remove(this.path)) {
      remove(answeredMarkerOf(this.path));
      this.release();
      return;
    }
    writeFileAtomic(answeredMarkerOf(this.path), new Date().toISOString());
    setTimeout(() => this.retire(), RETIRE_RETRY_MS).unref();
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
