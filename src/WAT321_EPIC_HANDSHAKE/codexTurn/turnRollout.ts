import { statSync } from "node:fs";
import { readRange } from "../../engine/fs/fileReaders";
import { parseLastAssistantText } from "../../shared/codexRollout/assistantTextParser";
import { getPayloadType, tryParseEntry } from "../../shared/codexRollout/rolloutEntry";
import { extractCurrentTurn } from "../../shared/codexRollout/rolloutTurnSlice";
import { parseStageInfo } from "../../shared/codexRollout/stageInfoParser";
import type { StageInfo } from "../../shared/codexRollout/turnStageTypes";

/**
 * One turn's view of its thread's rollout: nothing Codex wrote before
 * the turn was dispatched, and of what came after, only from the turn's
 * own `task_started` on. Constraint: Codex appends to the rollout ahead
 * of that event, so a file that grew does not yet hold the turn, and
 * the last turn in its tail can still be the one before.
 */

/** How much of a turn is read back. A longer turn is read from its
 * newest bytes, which is where the stage and the reply are. */
const TURN_TAIL_BYTES = 262_144;
/** How much of the file one search for the turn's start reads. */
const START_SCAN_BYTES = 1_048_576;
/** A rollout created this close to the dispatch, or after it, belongs
 * to a thread started for this turn. The slack covers a filesystem that
 * stamps creation to the second. */
const NEW_FILE_SLACK_MS = 2_000;
const NEWLINE = 0x0a;
const TASK_STARTED_MARK = Buffer.from('"task_started"');

interface TurnStageRead {
  info: StageInfo;
  /** Moves only when the file does, so a poller can skip a read it has
   * already acted on. */
  version: number;
}

export interface TurnRollout {
  /** The turn's stage as the rollout shows it, null until the turn's
   * `task_started` is on disk. */
  stage(): TurnStageRead | null;
  /** The turn's final answer once the rollout shows the turn complete
   * with a non-empty message, else null. */
  completedReply(): string | null;
}

interface FileStamp {
  size: number;
  mtimeMs: number;
  birthtimeMs: number;
}

function stampOf(path: string): FileStamp | null {
  try {
    const st = statSync(path);
    return { size: st.size, mtimeMs: st.mtimeMs, birthtimeMs: st.birthtimeMs };
  } catch {
    return null;
  }
}

/** Search `[from, size)` for a `task_started` event. `at` is where its
 * line begins, and `resumeAt` is where the next search picks up: the
 * first line that is not whole yet. Null when the file cannot be read. */
function findTaskStarted(
  path: string,
  from: number,
  size: number
): { at: number | null; resumeAt: number } | null {
  let offset = from;
  while (offset < size) {
    const chunk = readRange(path, offset, Math.min(START_SCAN_BYTES, size - offset));
    if (chunk === null) return null;
    let lineStart = 0;
    let lineEnd = chunk.indexOf(NEWLINE);
    while (lineEnd !== -1) {
      const line = chunk.subarray(lineStart, lineEnd);
      if (line.includes(TASK_STARTED_MARK)) {
        const entry = tryParseEntry(line.toString("utf8"));
        if (entry?.type === "event_msg" && getPayloadType(entry) === "task_started") {
          return { at: offset + lineStart, resumeAt: offset + lineStart };
        }
      }
      lineStart = lineEnd + 1;
      lineEnd = chunk.indexOf(NEWLINE, lineStart);
    }
    if (lineStart > 0) {
      offset += lineStart;
    } else if (chunk.length === START_SCAN_BYTES) {
      // One line longer than a whole read. It is stepped over.
      offset += chunk.length;
    } else {
      // The last line is still being written.
      break;
    }
  }
  return { at: null, resumeAt: offset };
}

/** The last assistant text of the turn, null when it is blank. */
function finalAnswerIn(turnText: string): string | null {
  const text = parseLastAssistantText(extractCurrentTurn(turnText));
  return text.trim().length > 0 ? text : null;
}

/** Open the view as the turn is dispatched, before `turn/start` is
 * sent. The path is asked again until it resolves, since Codex creates
 * a new thread's rollout a moment after the thread starts. */
export function openTurnRollout(resolveRolloutPath: () => string | null): TurnRollout {
  const openedAt = Date.now();
  let path = resolveRolloutPath();
  /** Where the search for the turn's start resumes, null until the file
   * is first seen. Nothing below it is ever read. */
  let scanFrom: number | null = path === null ? null : (stampOf(path)?.size ?? null);
  let turnStart: number | null = null;
  let seenSize = -1;
  let seenMtimeMs = -1;
  let version = 0;
  let turnText: string | null = null;
  let stageInfo: StageInfo | null = null;
  let reply: string | null | undefined;

  /** Read the turn again when the file has moved. An unreadable file
   * keeps the last read, and the next call asks again. */
  const refresh = (): void => {
    path ??= resolveRolloutPath();
    if (path === null) return;
    const stamp = stampOf(path);
    if (stamp === null) return;
    if (stamp.size === seenSize && stamp.mtimeMs === seenMtimeMs) return;

    // First sight of a file that was not there at dispatch. One born
    // since then holds only this turn. An older one was missed, so all
    // it holds now counts as earlier.
    scanFrom ??= stamp.birthtimeMs >= openedAt - NEW_FILE_SLACK_MS ? 0 : stamp.size;
    if (stamp.size < (turnStart ?? scanFrom)) {
      // Rewritten under the turn. What it holds now cannot be placed,
      // so the search starts over from its end.
      scanFrom = stamp.size;
      turnStart = null;
    }
    if (turnStart === null) {
      const found = findTaskStarted(path, scanFrom, stamp.size);
      if (found === null) return;
      scanFrom = found.resumeAt;
      turnStart = found.at;
    }
    let text: string | null = null;
    if (turnStart !== null) {
      const from = Math.max(turnStart, stamp.size - TURN_TAIL_BYTES);
      const bytes = readRange(path, from, stamp.size - from);
      if (bytes === null) return;
      text = bytes.toString("utf8");
    }
    seenSize = stamp.size;
    seenMtimeMs = stamp.mtimeMs;
    turnText = text;
    version++;
    stageInfo = null;
    reply = undefined;
  };

  return {
    stage() {
      refresh();
      if (turnText === null) return null;
      stageInfo ??= parseStageInfo(turnText);
      return { info: stageInfo, version };
    },
    completedReply() {
      refresh();
      if (turnText === null) return null;
      if (reply === undefined) {
        stageInfo ??= parseStageInfo(turnText);
        reply = stageInfo.stage === "complete" ? finalAnswerIn(turnText) : null;
      }
      return reply;
    },
  };
}
