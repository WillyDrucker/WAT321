import { randomUUID } from "node:crypto";
import {
  closeSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  rmdirSync,
  rmSync,
  statSync,
  writeSync,
} from "node:fs";
import { hostname } from "node:os";
import { dirname } from "node:path";
import { isPidAlive } from "../pidLiveness";

/**
 * A single-holder claim file: one VS Code window owns it at a time,
 * through an atomic exclusive create. A claim is taken over once its
 * window has exited or its stamp is past the TTL. Constraint: an
 * unparseable claim is judged by file mtime. A crash between create and
 * write leaves an empty one, which would otherwise block every window.
 */

/** This process's mark on the claims it holds. Refresh and release act
 * only on a claim that carries it, never on a successor's. */
const OWNER = randomUUID();
const HOST = hostname();

/** How long a takeover may hold its gate. A crash inside one leaves the
 * gate behind, and past this age the next window clears it. */
const TAKEOVER_GATE_MS = 10_000;

interface Claim {
  acquiredAt: number;
  /** The holder's process and machine. A claim whose process has
   * exited on this machine is abandoned whatever its stamp says. */
  pid: number;
  host: string;
  owner: string;
}

function stamp(): string {
  const claim: Claim = { acquiredAt: Date.now(), pid: process.pid, host: HOST, owner: OWNER };
  return JSON.stringify(claim);
}

/** The claim a file holds, or null when it is not one. Each reader
 * checks the fields it uses: a claim written by another WAT321 build
 * or by the MCP runtime can carry fewer. */
function parseClaim(raw: string): Partial<Claim> | null {
  try {
    const parsed: unknown = JSON.parse(raw);
    return typeof parsed === "object" && parsed !== null ? (parsed as Partial<Claim>) : null;
  } catch {
    return null;
  }
}

/** Tries to claim `claimPath`. True when the caller now holds the
 * claim, false while another window holds a live one. */
export function tryAcquireClaim(claimPath: string, ttlMs: number): boolean {
  try {
    mkdirSync(dirname(claimPath), { recursive: true });
  } catch {
    return false;
  }
  if (writeNewClaim(claimPath)) return true;
  return isAbandoned(claimPath, ttlMs) && takeOverAbandonedClaim(claimPath, ttlMs);
}

/** Who holds `claimPath`: this process, a live holder elsewhere, or
 * nobody, which covers no claim at all and one whose holder is gone. A
 * claim that exists but does not read counts as held elsewhere. */
export function claimHolder(claimPath: string, ttlMs: number): "mine" | "other" | "none" {
  let raw: string;
  try {
    raw = readFileSync(claimPath, "utf8");
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === "ENOENT" ? "none" : "other";
  }
  if (parseClaim(raw)?.owner === OWNER) return "mine";
  return isAbandoned(claimPath, ttlMs) ? "none" : "other";
}

/** Restamps a claim this window holds, so work that outlasts the TTL
 * is not taken for a crashed owner and claimed a second time. Written
 * in place: the stamp never changes length, so no reader sees a
 * truncated file. Best-effort, and a no-op once the claim is gone. */
export function refreshClaim(claimPath: string): void {
  try {
    const fd = openSync(claimPath, "r+");
    try {
      if (parseClaim(readFileSync(fd, "utf8"))?.owner === OWNER) writeSync(fd, stamp(), 0);
    } finally {
      closeSync(fd);
    }
  } catch {
    // best-effort
  }
}

/** Releases a claim this window holds, and leaves one a successor took
 * over. Best-effort. */
export function releaseClaim(claimPath: string): void {
  try {
    if (parseClaim(readFileSync(claimPath, "utf8"))?.owner !== OWNER) return;
    rmSync(claimPath, { force: true });
  } catch {
    // best-effort
  }
}

/** Creates the claim with an exclusive open, which fails when the file
 * exists. Constraint: the stamp is written through the descriptor that
 * open returned. Reopening the path to write would leave a moment in
 * which the claim is empty. */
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

/** True when the claim has no live holder: its process has exited on
 * this machine, or its stamp is past the TTL. A claim that is gone or
 * unreadable is taken to be held, and the next scan asks again. */
function isAbandoned(claimPath: string, ttlMs: number): boolean {
  try {
    const claim = parseClaim(readFileSync(claimPath, "utf8"));
    if (claim === null) return Date.now() - statSync(claimPath).mtimeMs > ttlMs;
    const acquiredAt = typeof claim.acquiredAt === "number" ? claim.acquiredAt : 0;
    if (Date.now() - acquiredAt > ttlMs) return true;
    return claim.host === HOST && typeof claim.pid === "number" && !isPidAlive(claim.pid);
  } catch {
    return false;
  }
}

/** Replaces an abandoned claim with this window's. Windows that judged
 * it abandoned together pass a gate one at a time and judge it again
 * inside, so the claim the first one makes is not removed by the next. */
function takeOverAbandonedClaim(claimPath: string, ttlMs: number): boolean {
  const gate = `${claimPath}.takeover`;
  if (!enterGate(gate)) return false;
  try {
    if (!isAbandoned(claimPath, ttlMs)) return false;
    rmSync(claimPath, { force: true });
    return writeNewClaim(claimPath);
  } catch {
    return false;
  } finally {
    try {
      rmdirSync(gate);
    } catch {
      // best-effort
    }
  }
}

/** Makes the gate folder, which fails while another window is inside.
 * A gate left by a crash is moved to a name only this call uses before
 * it goes, so of the windows that judged it stale one clears it. A gate
 * found fresh once moved was made by a window that entered in between,
 * and goes back. */
function enterGate(gate: string): boolean {
  try {
    mkdirSync(gate);
    return true;
  } catch {
    // held, or left by a crash
  }
  try {
    if (!isStaleGate(gate)) return false;
    const aside = `${gate}.${randomUUID()}`;
    renameSync(gate, aside);
    if (!isStaleGate(aside)) {
      giveBackGate(aside, gate);
      return false;
    }
    rmdirSync(aside);
    mkdirSync(gate);
    return true;
  } catch {
    return false;
  }
}

function isStaleGate(path: string): boolean {
  return Date.now() - statSync(path).mtimeMs > TAKEOVER_GATE_MS;
}

/** Puts back a live gate this window moved. Constraint: when a third
 * window has made a gate meanwhile, the moved one is removed instead,
 * and the window it belonged to finishes beside the third. */
function giveBackGate(aside: string, gate: string): void {
  try {
    renameSync(aside, gate);
  } catch {
    try {
      rmdirSync(aside);
    } catch {
      // best-effort
    }
  }
}
