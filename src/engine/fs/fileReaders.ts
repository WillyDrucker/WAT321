import {
  readFileSync,
  statSync,
  openSync,
  readSync,
  closeSync,
} from "node:fs";

/**
 * Bounded reads over transcripts and rollouts. Every reader returns
 * null (or 0) on any I/O error so a poll never throws on a file that
 * is mid-write or mid-delete. Tail and head reads cap the bytes so a
 * multi-MB rollout costs the same as a small one.
 */

const DEFAULT_TAIL_BYTES = 262_144;
const DEFAULT_HEAD_BYTES = 8_192;
const FIRST_LINE_CHUNK_BYTES = 16_384;

/** File size in bytes, or 0 when the path is null or unreadable. */
export function fileSizeOrZero(path: string | null): number {
  if (!path) return 0;
  try {
    return statSync(path).size;
  } catch {
    return 0;
  }
}

/** `bytes` from one end of a file, or all of it when it is smaller. */
function readEnd(path: string, bytes: number, fromEnd: boolean): string | null {
  try {
    const size = statSync(path).size;
    if (size <= bytes) return readFileSync(path, "utf8");

    const fd = openSync(path, "r");
    try {
      const buf = Buffer.alloc(bytes);
      const n = readSync(fd, buf, 0, bytes, fromEnd ? size - bytes : 0);
      return buf.subarray(0, n).toString("utf8");
    } finally {
      closeSync(fd);
    }
  } catch {
    return null;
  }
}

/** The last `bytes` of a file. The cut can land inside a line, so the
 * first line of a tail may be torn. */
export function readTail(
  path: string,
  bytes: number = DEFAULT_TAIL_BYTES
): string | null {
  return readEnd(path, bytes, true);
}

/** The first `bytes` of a file. The last line of a head may be torn. */
export function readHead(
  path: string,
  bytes: number = DEFAULT_HEAD_BYTES
): string | null {
  return readEnd(path, bytes, false);
}

/** Up to `bytes` of a file from `offset`, fewer when the file ends
 * first. Returned as bytes, since a caller that tracks offsets cannot
 * count them in decoded text. */
export function readRange(path: string, offset: number, bytes: number): Buffer | null {
  try {
    const fd = openSync(path, "r");
    try {
      const buf = Buffer.alloc(bytes);
      const n = readSync(fd, buf, 0, bytes, offset);
      return buf.subarray(0, n);
    } finally {
      closeSync(fd);
    }
  } catch {
    return null;
  }
}

/** The first line of a file, read in chunks so a line far longer than a
 * head read still comes back whole: a rollout's `session_meta` line
 * runs to tens of kilobytes. Null on an I/O error, on an empty file,
 * and when no newline appears within `maxBytes`. */
export function readFirstLine(
  path: string,
  maxBytes: number = 262_144
): string | null {
  try {
    const fd = openSync(path, "r");
    try {
      const chunks: Buffer[] = [];
      let offset = 0;
      while (offset < maxBytes) {
        const chunk = Buffer.alloc(Math.min(FIRST_LINE_CHUNK_BYTES, maxBytes - offset));
        const n = readSync(fd, chunk, 0, chunk.length, offset);
        const newline = chunk.subarray(0, n).indexOf(0x0a);
        if (newline >= 0) {
          chunks.push(chunk.subarray(0, newline));
          return Buffer.concat(chunks).toString("utf8");
        }
        chunks.push(chunk.subarray(0, n));
        offset += n;
        if (n < chunk.length) {
          // The file ended with no newline, so the line is all of it.
          const line = Buffer.concat(chunks).toString("utf8");
          return line.length > 0 ? line : null;
        }
      }
      return null;
    } finally {
      closeSync(fd);
    }
  } catch {
    return null;
  }
}
