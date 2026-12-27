import { readFileSync } from "node:fs";
import { writeFileAtomic } from "../../engine/fs/atomicWrite";
import { readHead, readTail } from "../../engine/fs/fileReaders";
import { jsonLines, jsonLinesNewestFirst, objectIn, parseJsonObject } from "../../engine/json";
import { readSessionHeader, turnSettingsIn } from "../../shared/codexSessions/sessionHeader";

/**
 * The model in a session's file. It's there three times: in the header, which is what Codex resumes with, at
 * the first turn and at the newest one. The caller knows that the session is the bridge's.
 */

/** The first turn names it at its start or not at all. */
const TURN_CONTEXT_SCAN_LINES = 12;

/** What the session was made with. Some files only have it at the first turn, and without it an old session
 * would move to Codex's default. */
function readRolloutEffectiveModel(rolloutPath: string): string | null {
  const fromHeader = readSessionHeader(rolloutPath)?.model ?? null;
  if (fromHeader !== null) return fromHeader;

  for (const entry of jsonLines(readHead(rolloutPath, 262_144) ?? "", TURN_CONTEXT_SCAN_LINES)) {
    const settings = turnSettingsIn(entry);
    if (settings !== null) return settings.model;
  }
  return null;
}

/** How much of the file's end is searched, one after the other. FRICTION: the newest turn names its model at
 * its start, and a long one has pushed that several megabytes back. */
const LATEST_MODEL_TAIL_WINDOWS = [262_144, 4_194_304, 33_554_432] as const;

/** What the session ran on last, which is where somebody left off who goes back to it. */
export function readRolloutLatestModel(rolloutPath: string): string | null {
  let previousLength = -1;
  for (const window of LATEST_MODEL_TAIL_WINDOWS) {
    const raw = readTail(rolloutPath, window);
    if (raw === null) break;
    // The file had no more than that.
    if (raw.length <= previousLength) break;
    previousLength = raw.length;

    for (const entry of jsonLinesNewestFirst(raw)) {
      const settings = turnSettingsIn(entry);
      if (settings !== null) return settings.model;
    }
  }
  return readRolloutEffectiveModel(rolloutPath);
}

/** False when it didn't work, as on Windows while Codex has the file open. */
export function rewriteRolloutModelSlug(
  rolloutPath: string,
  newSlug: string
): boolean {
  let raw: string;
  try {
    raw = readFileSync(rolloutPath, "utf8");
  } catch {
    return false;
  }
  const newlineIdx = raw.indexOf("\n");
  if (newlineIdx < 0) return false;
  const header = parseJsonObject(raw.slice(0, newlineIdx));
  const payload = objectIn(header, "payload");
  if (header?.type !== "session_meta" || payload === null) return false;
  const rewritten = JSON.stringify({ ...header, payload: { ...payload, model: newSlug } });
  return writeFileAtomic(rolloutPath, rewritten + raw.slice(newlineIdx));
}
