import { readFileSync } from "node:fs";
import { writeFileAtomic } from "../../engine/fs/atomicWrite";
import { type JsonObject, jsonLines, parseJsonObject, textIn } from "../../engine/json";
import { CODEX_SESSION_INDEX_PATH } from "../providers/codex/codexHome";

/** Codex's list of its sessions and their names. A deleted session keeps its line in there. */

export interface IndexedSession {
  id: string | null;
  name: string;
  createdAt: string | null;
}

function sessionOf(entry: JsonObject): IndexedSession {
  return { id: textIn(entry, "id"), name: textIn(entry, "thread_name") ?? "", createdAt: textIn(entry, "created_at") };
}

/** Empty when there's no list, or none that can be read. */
export function listIndexedSessions(): IndexedSession[] {
  try {
    return [...jsonLines(readFileSync(CODEX_SESSION_INDEX_PATH, "utf8"))].map(sessionOf);
  } catch {
    return [];
  }
}

/** The session's name, or "". A new name is a new line, so the last one counts. */
export function sessionName(id: string): string {
  return listIndexedSessions().filter((session) => session.id === id).at(-1)?.name ?? "";
}

/** Takes out the lines of these sessions and says how many. It throws when the file can't be read or written.
 * A line that's no session stays. */
export function removeFromIndex(isGone: (session: IndexedSession) => boolean): number {
  const lines = readFileSync(CODEX_SESSION_INDEX_PATH, "utf8").split("\n").filter((line) => line.trim() !== "");
  const kept = lines.filter((line) => {
    const entry = parseJsonObject(line);
    return entry === null || !isGone(sessionOf(entry));
  });
  if (kept.length < lines.length && !writeFileAtomic(CODEX_SESSION_INDEX_PATH, `${kept.join("\n")}\n`)) {
    throw new Error("Codex's list of sessions can't be written");
  }
  return lines.length - kept.length;
}
