import { statSync } from "node:fs";
import { readRange } from "../../engine/fs/fileReaders";
import { objectIn, parseJsonObject, textIn } from "../../engine/json";
import { endOfTurn, eventsIn, rolloutEvent } from "../../shared/codexSessions/rolloutEvent";
import { readTurnProgress, type TurnProgress } from "../../shared/codexSessions/turnProgress";

/**
 * One turn's part of its session's file. Another turn's answer is never taken for this one's, not even one
 * that another window asked for in the same session: Codex names the turn where it starts and ends. FRICTION:
 * Codex writes to the file before a turn starts, so a file that grew may not have it yet.
 */

/** The end of a long turn is enough, since its stage and its answer are there. */
const TURN_TAIL_BYTES = 262_144;
/** How much is read at once in the search for a turn's start. */
const SCAN_BYTES = 1_048_576;
/** A file made this close to the prompt is from a session made for it. Some systems only keep whole seconds. */
const NEW_FILE_SLACK_MS = 2_000;
const NEWLINE = 0x0a;
const TASK_STARTED_MARK = Buffer.from('"task_started"');

interface TurnRead {
  progress: TurnProgress;
  /** Changes only when the file does. */
  version: number;
}

export interface TurnRollout {
  /** Known once `turn/start` has answered. */
  setTurnId(id: string): void;
  /** Null until the turn's start is in the file. */
  read(): TurnRead | null;
  /** Null until the file says that the turn ended with an answer. One that failed has none. */
  completedReply(): string | null;
}

interface TurnStart {
  /** Where its line begins. */
  at: number;
  /** Null for a Codex that doesn't name its turns. */
  turnId: string | null;
}

function stampOf(path: string): { size: number; mtimeMs: number; birthtimeMs: number } | null {
  try {
    return statSync(path);
  } catch {
    return null;
  }
}

/** The turns that start from here on, and where to go on next time: at the first line that isn't whole yet.
 * Null when the file can't be read. */
function findTurnStarts(
  path: string,
  from: number,
  size: number
): { starts: TurnStart[]; resumeAt: number } | null {
  const starts: TurnStart[] = [];
  let offset = from;
  while (offset < size) {
    const chunk = readRange(path, offset, Math.min(SCAN_BYTES, size - offset));
    if (chunk === null) return null;
    let lineStart = 0;
    let lineEnd = chunk.indexOf(NEWLINE);
    while (lineEnd !== -1) {
      const line = chunk.subarray(lineStart, lineEnd);
      const event = line.includes(TASK_STARTED_MARK) ? rolloutEvent(parseJsonObject(line.toString("utf8")) ?? {}) : null;
      if (event?.kind === "event_msg/task_started") {
        starts.push({ at: offset + lineStart, turnId: textIn(event.payload, "turn_id") });
      }
      lineStart = lineEnd + 1;
      lineEnd = chunk.indexOf(NEWLINE, lineStart);
    }
    // A line longer than that is passed over. The last one can still be on its way.
    if (lineStart > 0) offset += lineStart;
    else if (chunk.length === SCAN_BYTES) offset += chunk.length;
    else break;
  }
  return { starts, resumeAt: offset };
}

/** The answer where the turn ends, or null while it runs and when it failed. When Codex leaves out the answer
 * or the turn's name, the last message counts, but only if no other turn has started since. */
function replyIn(turnText: string, turnId: string | null, isAlone: boolean): string | null {
  const events = [...eventsIn(turnText)];
  for (let i = events.length - 1; i >= 0; i--) {
    const { kind, payload } = events[i];
    if (kind !== "event_msg/task_complete") continue;
    const ended = textIn(payload, "turn_id");
    if (turnId === null || ended === null ? !isAlone : ended !== turnId) continue;
    // What Codex said up to there isn't its answer.
    if (objectIn(payload, "error") !== null) return null;
    const answer = textIn(payload, "last_agent_message") ?? (isAlone ? endOfTurn(events.slice(0, i).reverse()) : null);
    return answer === null || answer.trim() === "" ? null : answer;
  }
  return null;
}

/** Opened before `turn/start` goes out. A new session's file comes a moment later, so its path is asked for
 * again until it's there. */
export function openTurnRollout(resolvePath: () => string | null): TurnRollout {
  const openedAt = Date.now();
  let path = resolvePath();
  let turnId: string | null = null;
  let starts: TurnStart[] = [];
  /** Nothing before this is ever read. Null until the file is there. */
  let scanFrom: number | null = path === null ? null : (stampOf(path)?.size ?? null);
  let seen = "";
  let version = 0;
  let turnText: string | null = null;
  let progress: TurnProgress | null = null;
  let reply: string | null | undefined;

  /** The turn by its name, or else the first one since the prompt. */
  const ownStart = (): TurnStart | undefined =>
    starts.find((start) => start.turnId !== null && start.turnId === turnId) ?? starts[0];

  /** A file that can't be read keeps what was read before. */
  const refresh = (): void => {
    path ??= resolvePath();
    if (path === null) return;
    const stamp = stampOf(path);
    if (stamp === null || seen === `${stamp.size} ${stamp.mtimeMs}`) return;

    // One that wasn't found at first and is older only has earlier turns so far.
    scanFrom ??= stamp.birthtimeMs >= openedAt - NEW_FILE_SLACK_MS ? 0 : stamp.size;
    if (stamp.size < scanFrom) {
      // Written anew under the turn, so nothing in it can be told apart.
      scanFrom = stamp.size;
      starts = [];
    }
    const found = findTurnStarts(path, scanFrom, stamp.size);
    if (found === null) return;
    starts = [...starts, ...found.starts];
    scanFrom = found.resumeAt;

    const start = ownStart();
    let text: string | null = null;
    if (start !== undefined) {
      const from = Math.max(start.at, stamp.size - TURN_TAIL_BYTES);
      const bytes = readRange(path, from, stamp.size - from);
      if (bytes === null) return;
      text = bytes.toString("utf8");
    }
    seen = `${stamp.size} ${stamp.mtimeMs}`;
    turnText = text;
    version++;
    progress = null;
    reply = undefined;
  };

  return {
    setTurnId(id) {
      turnId = id;
    },
    read() {
      refresh();
      if (turnText === null) return null;
      progress ??= readTurnProgress(turnText);
      return { progress, version };
    },
    completedReply() {
      refresh();
      const start = ownStart();
      if (turnText === null || start === undefined) return null;
      // Another window's turn, or one that can't be told from it yet.
      if (start.turnId !== null && start.turnId !== turnId) return null;
      if (reply === undefined) reply = replyIn(turnText, start.turnId, starts.at(-1) === start);
      return reply;
    },
  };
}
