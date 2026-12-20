import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { readTail } from "../engine/fs/fileReaders";
import { isSameWorkspaceTree } from "../engine/fs/pathIdentity";
import {
  jsonlEntriesNewestFirst,
  stringField,
} from "../shared/sessionTokens/jsonlEntries";
import type { TurnReading } from "../shared/turnState";
import { readCodexTurn } from "./codexTurnClassifier";
import { parseCwd } from "./rolloutParsers";
import {
  rankRollouts,
  type RolloutCandidate,
  type RolloutDiscoveryResult,
} from "./rolloutRanking";

/**
 * Finds a workspace's rollouts in Codex's dated tree,
 * `~/.codex/sessions/YYYY/MM/DD/`, and a session's title in
 * `session_index.jsonl`. Constraint: a rollout stays in the folder of
 * the day its session was created however long the session is written
 * to, so a scan reads the newest day folders and not only today's.
 */

/** Day folders a scan reads, newest first. An older rollout is reached
 * only as the one already being followed. */
const MAX_DAYS_TO_SCAN = 30;

/** What a scan keeps about a rollout it has read. A rollout's cwd
 * never changes, and its turn only when the file does, so a later scan
 * opens a file again only after it was written. */
interface RememberedRollout {
  cwd: string;
  inWorkspace: boolean;
  /** The file's time and size when `turn` was read, -1 before. */
  mtimeMs: number;
  size: number;
  turn: TurnReading;
}

/** The folders in `dir`, newest name first. */
function foldersNewestFirst(dir: string): string[] {
  try {
    return readdirSync(dir, { withFileTypes: true })
      .filter((entry) => entry.isDirectory() || entry.isSymbolicLink())
      .map((entry) => entry.name)
      .sort()
      .reverse();
  } catch {
    return [];
  }
}

function rolloutFilesIn(dayDir: string): string[] {
  try {
    return readdirSync(dayDir).filter(
      (f) => f.startsWith("rollout-") && f.endsWith(".jsonl")
    );
  } catch {
    return [];
  }
}

export class RolloutScanner {
  private readonly remembered = new Map<string, RememberedRollout>();

  constructor(private readonly workspacePath: string) {}

  /** Drops what earlier scans read. */
  forget(): void {
    this.remembered.clear();
  }

  /** Reads the workspace's rollouts and picks the one to follow.
   * `followedPath` stays in the running once its day folder has aged
   * out of the scan, which happens to a session kept open for weeks.
   * It competes like any other, so a newer session still takes over,
   * and it is held to the workspace like any other, so it never brings
   * in another project's session. */
  scan(
    codexDir: string,
    followedPath: string | null,
    now: number
  ): RolloutDiscoveryResult {
    const sessionsDir = join(codexDir, "sessions");
    const candidates: RolloutCandidate[] = [];
    const seen = new Set<string>();
    const consider = (path: string): void => {
      if (seen.has(path)) return;
      seen.add(path);
      const candidate = this.read(path);
      if (candidate !== null) candidates.push(candidate);
    };

    let daysScanned = 0;
    walk: for (const year of foldersNewestFirst(sessionsDir)) {
      for (const month of foldersNewestFirst(join(sessionsDir, year))) {
        for (const day of foldersNewestFirst(join(sessionsDir, year, month))) {
          if (daysScanned >= MAX_DAYS_TO_SCAN) break walk;
          daysScanned++;
          const dayDir = join(sessionsDir, year, month, day);
          for (const file of rolloutFilesIn(dayDir)) consider(join(dayDir, file));
        }
      }
    }
    if (followedPath !== null) consider(followedPath);

    for (const path of this.remembered.keys()) {
      if (!seen.has(path)) this.remembered.delete(path);
    }
    return rankRollouts(candidates, now);
  }

  /** One rollout as a candidate, or null when it belongs to another
   * workspace or cannot be read. */
  private read(path: string): RolloutCandidate | null {
    let known = this.remembered.get(path);
    if (known === undefined) {
      // A file with no cwd yet is new and still being written. It is
      // not remembered, so the next scan reads it again.
      const cwd = parseCwd(path);
      if (!cwd) return null;
      known = {
        cwd,
        inWorkspace: isSameWorkspaceTree(this.workspacePath, cwd),
        mtimeMs: -1,
        size: -1,
        turn: { kind: "unknown", completedAt: null },
      };
      this.remembered.set(path, known);
    }
    if (!known.inWorkspace) return null;

    let mtimeMs: number;
    let size: number;
    try {
      ({ mtimeMs, size } = statSync(path));
    } catch {
      return null;
    }
    if (mtimeMs !== known.mtimeMs || size !== known.size) {
      const tail = readTail(path);
      known.turn = tail ? readCodexTurn(tail) : { kind: "unknown", completedAt: null };
      // A tail that could not be read is not remembered either.
      known.mtimeMs = tail ? mtimeMs : -1;
      known.size = tail ? size : -1;
    }
    return {
      path,
      mtime: mtimeMs,
      turnState: known.turn.kind,
      completedTurnAt: known.turn.completedAt,
      cwd: known.cwd,
    };
  }
}

/** A session's thread name from `session_index.jsonl`, or "". The
 * index is append-only, so the newest entry for the id is the one that
 * counts. */
export function getSessionTitle(codexDir: string, sessionId: string): string {
  let index: string;
  try {
    index = readFileSync(join(codexDir, "session_index.jsonl"), "utf8");
  } catch {
    return "";
  }
  for (const entry of jsonlEntriesNewestFirst(index)) {
    if (entry.id === sessionId) return stringField(entry, "thread_name");
  }
  return "";
}
