import { readTail } from "../engine/fs/fileReaders";
import type { TurnReading } from "../shared/turnState";
import { readClaudeTurn } from "./claudeTurnClassifier";

/**
 * The Claude transcript tails a poll reads, and each transcript's turn
 * at the file version it was read. A transcript is read again only
 * after it was written, by its time and size, and the tail the walk
 * read for the transcript the service follows serves the service too,
 * so a poll reads each written file once and an unwritten one never.
 */

interface FileVersion {
  mtimeMs: number;
  size: number;
}

const UNREAD: TurnReading = { kind: "unknown", completedAt: null };

function sameVersion(a: FileVersion, mtimeMs: number, size: number): boolean {
  return a.mtimeMs === mtimeMs && a.size === size;
}

export class TranscriptTailCache {
  /** Each walked transcript's turn, kept between polls. */
  private readonly turns = new Map<string, FileVersion & { turn: TurnReading }>();
  /** The tails this poll read, dropped when the next walk begins, so
   * no more than one poll's tails are held. */
  private tails = new Map<string, FileVersion & { tail: string | null }>();

  /** A poll's walk begins. */
  beginWalk(): void {
    this.tails = new Map();
  }

  /** The transcript's turn at this version, read only when it changed.
   * A tail that could not be read is not kept, so the next walk tries
   * again. */
  turnOf(path: string, mtimeMs: number, size: number): TurnReading {
    const known = this.turns.get(path);
    if (known !== undefined && sameVersion(known, mtimeMs, size)) return known.turn;
    const tail = this.tailOf(path, mtimeMs, size);
    if (tail === null) {
      this.turns.delete(path);
      return UNREAD;
    }
    const turn = readClaudeTurn(tail);
    this.turns.set(path, { mtimeMs, size, turn });
    return turn;
  }

  /** The transcript's tail at this version: the one this poll already
   * read, else a new read. */
  tailOf(path: string, mtimeMs: number, size: number): string | null {
    const read = this.tails.get(path);
    if (read !== undefined && sameVersion(read, mtimeMs, size)) return read.tail;
    const tail = readTail(path);
    this.tails.set(path, { mtimeMs, size, tail });
    return tail;
  }

  /** Drops the turns of transcripts the walk no longer holds. */
  retain(paths: ReadonlySet<string>): void {
    for (const path of this.turns.keys()) {
      if (!paths.has(path)) this.turns.delete(path);
    }
  }

  forget(): void {
    this.turns.clear();
    this.tails = new Map();
  }
}
