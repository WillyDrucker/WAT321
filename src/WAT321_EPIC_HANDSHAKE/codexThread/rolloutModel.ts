import { readFileSync } from "node:fs";
import { writeFileAtomic } from "../../engine/fs/atomicWrite";
import { readFirstLine, readHead, readTail } from "../../engine/fs/fileReaders";

/**
 * The model slug a Codex rollout carries, read three ways and rewritten
 * one way. The header answers what `thread/resume` ships, the first
 * `turn_context` answers what the session was created with when the
 * header is silent, and the newest `turn_context` answers what it was
 * last running. Callers own the bridge-ownership gate, nothing here
 * checks it.
 */

/** `session_meta.payload.model` from the rollout header. Fixed when the
 * session is created, and what every `thread/resume` ships, so a slug
 * the installed Codex cannot run fails the next resume. */
export function readRolloutModelSlug(rolloutPath: string): string | null {
  const firstLine = readFirstLine(rolloutPath);
  if (firstLine === null) return null;
  try {
    const entry = JSON.parse(firstLine) as {
      type?: string;
      payload?: { model?: unknown };
    };
    if (entry.type !== "session_meta") return null;
    const model = entry.payload?.model;
    return typeof model === "string" ? model : null;
  } catch {
    return null;
  }
}

/** How many leading lines hold the first turn's `turn_context`. It is
 * written at the head of the first turn or not at all. */
const TURN_CONTEXT_SCAN_LINES = 12;

/** The model a session was created with: the header, else the first
 * `turn_context.model`, else null. Some rollouts carry no header model
 * and record it only on that event. Null there would let a caller
 * adopt Codex's current default and quietly move a long-lived session
 * onto another model. */
export function readRolloutEffectiveModel(rolloutPath: string): string | null {
  const fromHeader = readRolloutModelSlug(rolloutPath);
  if (fromHeader !== null) return fromHeader;

  // Generous cap: the header line alone runs to tens of kilobytes, and
  // a cap that split it would leave the first line unparseable.
  const raw = readHead(rolloutPath, 262_144);
  if (raw === null) return null;
  const lines = raw.split("\n");
  for (const line of lines.slice(0, TURN_CONTEXT_SCAN_LINES)) {
    if (line.length === 0) continue;
    let entry: { type?: string; payload?: { model?: unknown } };
    try {
      entry = JSON.parse(line) as typeof entry;
    } catch {
      // A truncated final line is expected when the head cap splits an
      // event. Stop rather than keep scanning garbage.
      break;
    }
    if (entry.type !== "turn_context") continue;
    const model = entry.payload?.model;
    if (typeof model === "string" && model.length > 0) return model;
  }
  return null;
}

/** Tail windows tried in order for the newest `turn_context`, stopping
 * at the first that holds one. The event opens a turn, so the end of a
 * rollout is the middle of that turn's output and one long turn can
 * push it megabytes back. Small first for the common short turn, and
 * the last is larger than any rollout seen, since a recovery is rare
 * and getting the model right is worth one full read.
 * history: a 4.7MB rollout hid it past 256KB, a 26MB one further. */
const LATEST_MODEL_TAIL_WINDOWS = [262_144, 4_194_304, 33_554_432] as const;

/** The model a session was last running: the newest
 * `turn_context.model`, else the creation model for a session that
 * never finished a turn. Recovering a session adopts this, the state
 * the user is returning to, where resume validation and repair need
 * the header. */
export function readRolloutLatestModel(rolloutPath: string): string | null {
  let previousLength = -1;
  for (const window of LATEST_MODEL_TAIL_WINDOWS) {
    const raw = readTail(rolloutPath, window);
    if (raw === null) break;
    // A window that read no more than the last already holds the
    // whole file.
    if (raw.length <= previousLength) break;
    previousLength = raw.length;

    const found = lastTurnContextModel(raw);
    if (found !== null) return found;
  }
  return readRolloutEffectiveModel(rolloutPath);
}

/** Newest `turn_context.model` in a chunk of rollout lines, null when
 * it holds none. A line that fails to parse is skipped: the first line
 * of a tail window is almost always cut mid-JSON. */
function lastTurnContextModel(raw: string): string | null {
  const lines = raw.split("\n");
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i];
    if (line.length === 0) continue;
    let entry: { type?: string; payload?: { model?: unknown } };
    try {
      entry = JSON.parse(line) as typeof entry;
    } catch {
      continue;
    }
    if (entry.type !== "turn_context") continue;
    const model = entry.payload?.model;
    if (typeof model === "string" && model.length > 0) return model;
  }
  return null;
}

/** Rewrite the header's model on a rollout the caller has already
 * confirmed the bridge owns. Only the first line changes, and the write
 * is atomic so a partial one cannot truncate the rollout. False on any
 * failure, including a rename Windows refuses while Codex holds the
 * file open mid-turn. */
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
  const firstLine = raw.slice(0, newlineIdx);
  const remainder = raw.slice(newlineIdx);
  let entry: {
    type?: string;
    payload?: Record<string, unknown>;
    [k: string]: unknown;
  };
  try {
    entry = JSON.parse(firstLine);
  } catch {
    return false;
  }
  if (entry.type !== "session_meta" || !entry.payload) return false;
  entry.payload = { ...entry.payload, model: newSlug };
  let rewrittenFirstLine: string;
  try {
    rewrittenFirstLine = JSON.stringify(entry);
  } catch {
    return false;
  }
  return writeFileAtomic(rolloutPath, rewrittenFirstLine + remainder);
}
