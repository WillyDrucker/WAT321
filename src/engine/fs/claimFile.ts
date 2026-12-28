import { randomUUID } from "node:crypto";
import { closeSync, mkdirSync, openSync, readFileSync, rmSync, statSync, writeSync } from "node:fs";
import { hostname } from "node:os";
import { dirname } from "node:path";
import { numberIn, parseJsonObject, textIn } from "../json";
import { isPidAlive } from "../pidLiveness";
import { alone } from "./exclusive";
import { removeFile } from "./remove";

/**
 * A file that says who does a job, so of several windows one does it. Whoever creates it has it. When its
 * process has ended or its time is over, the next one takes it.
 */

/** Marks our own. A successor's is neither renewed nor removed. */
const OWNER = randomUUID();
const HOST = hostname();

interface Claim {
  acquiredAt: number;
  /** On this PC a claim is over once its process is, whatever its time says. */
  pid: number;
  host: string;
  owner: string;
}

function stamp(): string {
  const claim: Claim = { acquiredAt: Date.now(), pid: process.pid, host: HOST, owner: OWNER };
  return JSON.stringify(claim);
}

const ownerOf = (text: string): string | null => textIn(parseJsonObject(text), "owner");

/** Says how this window got it: as a new one, or as one whose owner is gone. Null for somebody else's. */
export function tryAcquireClaim(claimPath: string, ttlMs: number): "new" | "abandoned" | null {
  try {
    mkdirSync(dirname(claimPath), { recursive: true });
  } catch {
    return null;
  }
  if (writeNewClaim(claimPath)) return "new";
  return isAbandoned(claimPath, ttlMs) && takeOverAbandonedClaim(claimPath, ttlMs) ? "abandoned" : null;
}

/** One that's there and can't be read counts as somebody else's. */
export function claimHolder(claimPath: string, ttlMs: number): "mine" | "other" | "none" {
  let raw: string;
  try {
    raw = readFileSync(claimPath, "utf8");
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === "ENOENT" ? "none" : "other";
  }
  if (ownerOf(raw) === OWNER) return "mine";
  return isAbandoned(claimPath, ttlMs) ? "none" : "other";
}

/** Sets its time to now, for work that takes longer than a claim lasts. In place, and always as long as
 * before, so nobody reads half of it. */
export function refreshClaim(claimPath: string): void {
  try {
    const fd = openSync(claimPath, "r+");
    try {
      if (ownerOf(readFileSync(fd, "utf8")) === OWNER) writeSync(fd, stamp(), 0);
    } finally {
      closeSync(fd);
    }
  } catch {
    // it runs out on its own
  }
}

export function releaseClaim(claimPath: string): void {
  try {
    if (ownerOf(readFileSync(claimPath, "utf8")) !== OWNER) return;
    rmSync(claimPath, { force: true });
  } catch {
    // it runs out on its own
  }
}

/** FRICTION: the text goes in through the handle that created it. Opened a second time, it would be empty for
 * a moment, and another window would take it for a broken one. */
function writeNewClaim(claimPath: string): boolean {
  try {
    const fd = openSync(claimPath, "wx");
    try {
      writeSync(fd, stamp());
    } finally {
      closeSync(fd);
    }
    return true;
  } catch {
    return false;
  }
}

/** A crash can leave an empty one, which goes by the time of the file. One that's gone by now isn't given up:
 * whoever asks looks again soon. */
function isAbandoned(claimPath: string, ttlMs: number): boolean {
  try {
    const claim = parseJsonObject(readFileSync(claimPath, "utf8"));
    if (claim === null) return Date.now() - statSync(claimPath).mtimeMs > ttlMs;
    if (Date.now() - (numberIn(claim, "acquiredAt") ?? 0) > ttlMs) return true;
    const pid = numberIn(claim, "pid");
    return claim.host === HOST && pid !== null && !isPidAlive(pid);
  } catch {
    return false;
  }
}

/** Replaces an abandoned claim. It's judged once more with nobody else at it, or a window that also found it
 * abandoned would remove the claim the first one has just made. */
function takeOverAbandonedClaim(claimPath: string, ttlMs: number): boolean {
  const taken = alone(claimPath, () => {
    if (!isAbandoned(claimPath, ttlMs)) return false;
    return removeFile(claimPath) && writeNewClaim(claimPath);
  });
  return taken ?? false;
}
