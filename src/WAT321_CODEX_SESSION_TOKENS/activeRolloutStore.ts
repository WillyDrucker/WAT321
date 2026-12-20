import { mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { writeFileAtomic } from "../engine/fs/atomicWrite";
import { isSameWorkspaceTree } from "../engine/fs/pathIdentity";
import { clientStateDir } from "../engine/wat321Paths";
import { parseCwd } from "./rolloutParsers";

/**
 * The rollout this workspace was last following, kept across a reload.
 * Constraint: Codex writes a session under the day it was created for
 * its whole life, so a session kept open for weeks ages out of the
 * discovery scan, and this pointer is how the next launch finds it
 * again. Kept per workspace, so two windows never overwrite each
 * other's, and checked on every read before it is trusted.
 */

function storePath(): string {
  return join(clientStateDir(), "codex-active-rollout.json");
}

/** The saved rollout, or null. A path comes back only while its file
 * still records a cwd in this workspace, so a stale pointer or another
 * project's is never adopted. */
export function readPersistedRollout(workspacePath: string): string | null {
  try {
    const raw = readFileSync(storePath(), "utf8");
    const path = (JSON.parse(raw) as { rolloutPath?: unknown }).rolloutPath;
    if (typeof path !== "string") return null;
    const cwd = parseCwd(path);
    return cwd && isSameWorkspaceTree(workspacePath, cwd) ? path : null;
  } catch {
    return null;
  }
}

function store(rolloutPath: string | null): void {
  try {
    mkdirSync(clientStateDir(), { recursive: true });
    writeFileAtomic(storePath(), JSON.stringify({ rolloutPath }));
  } catch {
    // A pointer that is not saved costs the next launch a scan.
  }
}

export function persistRollout(rolloutPath: string): void {
  store(rolloutPath);
}

export function clearPersistedRollout(): void {
  store(null);
}
