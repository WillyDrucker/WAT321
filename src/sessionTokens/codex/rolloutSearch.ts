import { type Dirent, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { readTail } from "../../engine/fs/fileReaders";
import { isSameWorkspaceTree } from "../../engine/fs/pathIdentity";
import { readSessionHeader } from "../../shared/codexSessions/sessionHeader";
import { CODEX_SESSIONS_DIR } from "../../shared/providers/codex/codexHome";
import { type TurnReading, UNREAD_TURN } from "../service/turnState";
import { readCodexTurn } from "./codexTurnClassifier";

/** A session of this project, as its file says. */
export interface FoundRollout {
  path: string;
  cwd: string;
  mtime: number;
  turn: TurnReading;
}

/** Codex has a folder for each day, and a session stays in that of the day it began. */
const NEWEST_DAYS = 30;

/** Finds the project's sessions among all of Codex's. A file is only read again when it was written. */
export class RolloutSearch {
  /** What's known of each file. `cwd` is null for one that isn't followed: it's of another project, or its
   * session does a part of another one's work. */
  private readonly known = new Map<string, { cwd: string | null; version: string; turn: TurnReading }>();

  constructor(private readonly workspacePath: string) {}

  forget(): void {
    this.known.clear();
  }

  /** `followed` is looked at too, however old it is. */
  find(followed: string | null): FoundRollout[] {
    const paths = new Set(newestDays().flatMap(rolloutsIn));
    if (followed !== null) paths.add(followed);
    for (const path of this.known.keys()) if (!paths.has(path)) this.known.delete(path);
    return [...paths].flatMap((path) => this.read(path) ?? []);
  }

  /** Null for a session of another project, and for one that can't be read. */
  read(path: string): FoundRollout | null {
    let known = this.known.get(path);
    if (known === undefined) {
      const header = readSessionHeader(path);
      // It's just being made, so the next search asks again.
      if (header === null || header.cwd === null) return null;
      const isOurs = !header.isSubagent && isSameWorkspaceTree(this.workspacePath, header.cwd);
      known = { cwd: isOurs ? header.cwd : null, version: "", turn: UNREAD_TURN };
      this.known.set(path, known);
    }
    if (known.cwd === null) return null;
    try {
      const { mtimeMs, size } = statSync(path);
      const version = `${mtimeMs} ${size}`;
      if (version !== known.version) {
        const tail = readTail(path);
        known.turn = tail === null ? UNREAD_TURN : readCodexTurn(tail);
        known.version = tail === null ? "" : version;
      }
      return { path, cwd: known.cwd, mtime: mtimeMs, turn: known.turn };
    } catch {
      return null;
    }
  }
}

function newestDays(): string[] {
  const days: string[] = [];
  for (const year of foldersNewestFirst(CODEX_SESSIONS_DIR)) {
    for (const month of foldersNewestFirst(year)) {
      days.push(...foldersNewestFirst(month));
      if (days.length >= NEWEST_DAYS) return days.slice(0, NEWEST_DAYS);
    }
  }
  return days;
}

function foldersNewestFirst(folder: string): string[] {
  return entriesOf(folder)
    .filter((entry) => entry.isDirectory() || entry.isSymbolicLink())
    .map((entry) => join(folder, entry.name))
    .sort()
    .reverse();
}

function rolloutsIn(folder: string): string[] {
  return entriesOf(folder)
    .filter(({ name }) => name.startsWith("rollout-") && name.endsWith(".jsonl"))
    .map(({ name }) => join(folder, name));
}

function entriesOf(folder: string): Dirent[] {
  try {
    return readdirSync(folder, { withFileTypes: true });
  } catch {
    return [];
  }
}
