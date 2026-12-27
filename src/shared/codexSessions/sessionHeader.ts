import { readFirstLine } from "../../engine/fs/fileReaders";
import { type JsonObject, objectIn, parseJsonObject, textIn } from "../../engine/json";

/** What the first line of a Codex session file says. */
export interface SessionHeader {
  /** The folder it works in. Two projects can have the same name, and only this tells them apart. */
  cwd: string | null;
  /** What Codex resumes it with. Some files only name it at the first turn. */
  model: string | null;
  /** Codex sent it off to do a part of another session's work. */
  isSubagent: boolean;
}

/** Null when the file isn't a session's, or can't be read. */
export function readSessionHeader(path: string): SessionHeader | null {
  // The line can be tens of kilobytes long, so it's read to its end.
  const line = parseJsonObject(readFirstLine(path) ?? "");
  const header = line?.type === "session_meta" ? objectIn(line, "payload") : null;
  if (header === null) return null;
  return {
    cwd: textIn(header, "cwd"),
    model: textIn(header, "model"),
    isSubagent: header.thread_source === "subagent" || objectIn(objectIn(header, "source"), "subagent") !== null,
  };
}

/** What a turn runs on. Both are from one line, so they belong together. */
export interface TurnSettings {
  model: string;
  effort: string | null;
}

/** Null for a line that names no model. */
export function turnSettingsIn(line: JsonObject): TurnSettings | null {
  const turn = line.type === "turn_context" ? objectIn(line, "payload") : null;
  const model = textIn(turn, "model");
  return model === null ? null : { model, effort: textIn(turn, "effort") };
}
