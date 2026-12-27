import { closeSync, openSync, readFileSync, readSync, statSync } from "node:fs";

/**
 * Reads parts of transcripts, so one of many megabytes costs as much as a small one. The CLIs write, move
 * and delete these files at any time, so what can't be read is null and never an error.
 */

const TAIL_BYTES = 262_144;
/** The most a CLI writes between two looks. */
const MOST_NEW_BYTES = 4_194_304;
const HEAD_BYTES = 8_192;
const LINE_CHUNK_BYTES = 16_384;

export function fileSizeOrZero(path: string | null): number {
  if (!path) return 0;
  try {
    return statSync(path).size;
  } catch {
    return 0;
  }
}

/** The end of a file. It can begin in the middle of a line. */
export function readTail(path: string, bytes = TAIL_BYTES): string | null {
  return readEnd(path, bytes, true);
}

/** The same with all that's new since the file had this size. FRICTION: Claude Code writes up to a megabyte
 * of files after a compaction, and Codex its whole new history in one line. What stands before that would be
 * out of reach. */
export function readNewTail(path: string, size: number, knownSize: number): string | null {
  const grown = Math.max(0, size - knownSize);
  return readTail(path, TAIL_BYTES + Math.min(grown, MOST_NEW_BYTES));
}

/** The beginning of a file. Its last line can be cut off. */
export function readHead(path: string, bytes = HEAD_BYTES): string | null {
  return readEnd(path, bytes, false);
}

function readEnd(path: string, bytes: number, isTail: boolean): string | null {
  try {
    const { size } = statSync(path);
    if (size <= bytes) return readFileSync(path, "utf8");
    return readRange(path, isTail ? size - bytes : 0, bytes)?.toString("utf8") ?? null;
  } catch {
    return null;
  }
}

/** Bytes and no text, since whoever keeps an offset can't count it in text. Fewer where the file ends. */
export function readRange(path: string, offset: number, bytes: number): Buffer | null {
  return reading(path, (file) => {
    const chunk = Buffer.alloc(bytes);
    return chunk.subarray(0, readSync(file, chunk, 0, bytes, offset));
  });
}

/** The first line, however long it is: a rollout begins with one of tens of kilobytes. Null for an empty
 * file, and for a line that doesn't end within `maxBytes`. */
export function readFirstLine(path: string, maxBytes = 262_144): string | null {
  return reading(path, (file) => {
    let read = Buffer.alloc(0);
    while (read.length < maxBytes) {
      const chunk = Buffer.alloc(Math.min(LINE_CHUNK_BYTES, maxBytes - read.length));
      const count = readSync(file, chunk, 0, chunk.length, read.length);
      const end = chunk.subarray(0, count).indexOf(0x0a);
      read = Buffer.concat([read, chunk.subarray(0, end === -1 ? count : end)]);
      const isFileOver = count < chunk.length;
      if (end !== -1 || (isFileOver && read.length > 0)) return read.toString("utf8");
      if (isFileOver) return null;
    }
    return null;
  });
}

function reading<T>(path: string, read: (file: number) => T): T | null {
  try {
    const file = openSync(path, "r");
    try {
      return read(file);
    } finally {
      closeSync(file);
    }
  } catch {
    return null;
  }
}
