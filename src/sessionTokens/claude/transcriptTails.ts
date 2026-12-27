import type { Stats } from "node:fs";
import { readNewTail } from "../../engine/fs/fileReaders";
import { type TurnReading, UNREAD_TURN } from "../service/turnState";
import { readClaudeTurn } from "./claudeTurnClassifier";

const versionOf = ({ mtimeMs, size }: Pick<Stats, "mtimeMs" | "size">): string => `${mtimeMs} ${size}`;

/** The ends of the project's transcripts. Each look reads a file once if it was written, and otherwise not
 * at all. */
export class TranscriptTails {
  private readonly turns = new Map<string, { version: string; size: number; turn: TurnReading }>();
  /** Those of this look only, since each can be a quarter of a megabyte. */
  private readonly tails = new Map<string, { version: string; tail: string | null }>();

  beginLook(): void {
    this.tails.clear();
  }

  turnOf(path: string, file: Stats): TurnReading {
    const version = versionOf(file);
    const known = this.turns.get(path);
    if (known?.version === version) return known.turn;
    const tail = this.tailOf(path, file);
    // One that can't be read is asked for again at the next look.
    if (tail === null) return UNREAD_TURN;
    const turn = readClaudeTurn(tail);
    this.turns.set(path, { version, size: file.size, turn });
    return turn;
  }

  tailOf(path: string, file: Stats): string | null {
    const version = versionOf(file);
    const known = this.tails.get(path);
    if (known?.version === version) return known.tail;
    const tail = readNewTail(path, file.size, this.turns.get(path)?.size ?? file.size);
    this.tails.set(path, { version, tail });
    return tail;
  }

  /** Lets go of the sessions that are closed. */
  keepOnly(paths: readonly string[]): void {
    for (const path of this.turns.keys()) if (!paths.includes(path)) this.turns.delete(path);
  }

  forget(): void {
    this.turns.clear();
    this.tails.clear();
  }
}
