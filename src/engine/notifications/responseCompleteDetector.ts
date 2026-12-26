import { statSync } from "node:fs";
import type * as vscode from "vscode";
import type { ProviderKey } from "../contracts";
import type { EventHub } from "../eventHub";
import { logNotifEvent, type DetectorReason } from "./notifEventLog";
import { sessionIdFromPath } from "../transcriptSessionId";

/**
 * Watches a session-token service and emits `session.responseComplete`
 * when a turn finishes. The provider's parser, classifier, and tail
 * reader are passed in, so the engine reaches into no tool tier.
 */

/** A completion counts only while the transcript was written this
 * recently. A real one lands within seconds. A replayed state or a
 * session switch points at a transcript written long before. */
const RECENT_ACTIVITY_WINDOW_MS = 30_000;

interface SessionResponseFields {
  contextUsed: number;
  label: string;
  sessionTitle: string;
  /** When the session file last grew, in ms. */
  lastActiveAt: number;
  /** True when the app the session runs in notifies the user itself. A
   * toast from here would be a second one for the same turn. */
  selfAnnounced?: boolean;
}

type MaybeOkState = { status: "ok"; session: SessionResponseFields } | { status: string };

/** A finished turn in a workspace session other than the active one,
 * which the service queues for the detector to announce. */
export interface NonActiveCompletion {
  sessionId: string;
  transcriptPath: string;
  label: string;
  sessionTitle: string;
  /** When the observing window saw it, for the event log. */
  completedAtMs: number;
  /** The time on the entry that completed the turn, its identity. */
  completedTurnAt: number;
}

interface ResponseCompleteDetectorConfig {
  provider: ProviderKey;
  displayName: string;
  tokenService: {
    subscribe: (listener: (state: MaybeOkState) => void) => void;
    unsubscribe: (listener: (state: MaybeOkState) => void) => void;
    getActiveTranscriptPath: () => string | null;
    /** The non-active completions queued since the last call. */
    consumeNonActiveCompletions?: () => NonActiveCompletion[];
  };
  readTail: (path: string) => string | null;
  parseAssistantText: (tail: string) => string;
  /** True when the tail ends on a completed assistant turn. With no
   * classifier every context increase counts as one. */
  isTurnComplete: ((tail: string) => boolean) | null;
  /** The time on the entry that completed the tail's newest turn, or
   * null. It names one completion the same way in every window. */
  completedTurnAt: (tail: string) => number | null;
  /** False while notifications are off, which skips the preview parse. */
  shouldParsePreview: () => boolean;
  events: EventHub;
}

/** A completion's time when its turn names none, kept close to every
 * window's so the cross-window dedup tag agrees. The newest line
 * `timestamp` wins over the mtime, which can flush late on Windows
 * while Codex holds the file open. The caller's clock is the last
 * resort and can leak. */
function completionTimestamp(tail: string | null, path: string | null, fallback: number): number {
  const fromTail = tail ? newestLineTimestamp(tail) : null;
  if (fromTail !== null) return fromTail;
  if (path === null) return fallback;
  try {
    return statSync(path).mtimeMs;
  } catch {
    return fallback;
  }
}

/** Newest top-level `timestamp` in a JSONL tail, scanning back past
 * lines that carry none and the torn first line. */
function newestLineTimestamp(tail: string): number | null {
  const lines = tail.split("\n");
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i].trim();
    if (line.length === 0) continue;
    try {
      const ts = (JSON.parse(line) as { timestamp?: unknown }).timestamp;
      const ms = typeof ts === "string" ? Date.parse(ts) : NaN;
      if (Number.isFinite(ms)) return ms;
    } catch {
      // torn line, keep scanning back
    }
  }
  return null;
}

export function detectResponseComplete(
  cfg: ResponseCompleteDetectorConfig
): vscode.Disposable {
  let prevContextUsed = -1;
  // A path switch resets the baseline, so a context comparison across
  // two transcripts cannot fire a phantom completion.
  let prevTranscriptPath: string | null = null;
  // Every path seen so far. The path-switch trigger fires only on a
  // path's first encounter, so flipping back to a known session cannot
  // announce its old completion again.
  const seenPaths = new Set<string>();
  // Starts true so a cached done state replayed at startup is not read
  // as a fresh transition to done.
  let prevClassifierDone = true;
  // The last decision logged. A steady stream of identical "nothing
  // happened" decisions is logged once, which keeps the log's window on
  // the past measured in days and not minutes.
  let lastLogged = "";

  const listener = (state: MaybeOkState) => {
    // Another session's finished turn goes out on every emission,
    // whatever this session's state, so a followed session that waits
    // or is gone never holds it back.
    drainNonActiveCompletions(cfg);
    if (state.status !== "ok") return;
    const session = (state as { status: "ok"; session: SessionResponseFields }).session;
    const now = Date.now();

    const path = cfg.tokenService.getActiveTranscriptPath();
    const isPathSwitch = path !== prevTranscriptPath;
    const isNewPath = path !== null && !seenPaths.has(path);
    if (isPathSwitch) {
      prevTranscriptPath = path;
      prevContextUsed = -1;
      prevClassifierDone = true;
    }
    if (path !== null) seenPaths.add(path);

    const isFirstRead = prevContextUsed === -1;
    const contextChanged = session.contextUsed !== prevContextUsed;
    const isIncrease = session.contextUsed > prevContextUsed;

    const mtimeFresh =
      now - session.lastActiveAt <= RECENT_ACTIVITY_WINDOW_MS;

    const tail = path ? cfg.readTail(path) : null;
    const classifierDone = cfg.isTurnComplete && tail
      ? cfg.isTurnComplete(tail)
      : true;

    const wasDone = prevClassifierDone;

    // Advanced before any return, so the next emission compares
    // against this one even when this one is held.
    if (contextChanged) prevContextUsed = session.contextUsed;
    prevClassifierDone = classifierDone;

    // The path moved to one never seen, already done and fresh: a turn
    // that finished during a session switch. A short prompt into
    // another session can complete before the path change is noticed,
    // and the first-read guard would swallow it.
    const pathSwitchCompletionTrigger =
      isPathSwitch &&
      isNewPath &&
      mtimeFresh &&
      classifierDone &&
      tail !== null;
    // The common case: context grew and the turn reads as done.
    const contextIncreaseTrigger = contextChanged && isIncrease && classifierDone;
    // The turn went from not done to done with no growth on this
    // emission, because an earlier one already took the growth while
    // the turn still read as running.
    const doneTransitionTrigger = !wasDone && classifierDone;

    let reason: DetectorReason;
    if (session.selfAnnounced) {
      reason = "suppress-self-announced";
    } else if (pathSwitchCompletionTrigger) {
      reason = "fire-path-switch-completion";
    } else if (isFirstRead) {
      reason = "suppress-first-read";
    } else if (!mtimeFresh) {
      reason = "suppress-mtime-stale";
    } else if (contextIncreaseTrigger) {
      reason = "fire-context-increase";
    } else if (doneTransitionTrigger) {
      reason = "fire-done-transition";
    } else {
      reason = "suppress-no-trigger";
    }
    const willFire = reason.startsWith("fire-");

    // Which gate caught an emission is the first question when a toast
    // never fired, so each distinct decision is logged.
    const flags = { contextChanged, isIncrease, classifierDone, mtimeFresh, isPathSwitch, isNewPath };
    const signature = `${path}|${reason}|${JSON.stringify(flags)}`;
    if (willFire || signature !== lastLogged) {
      lastLogged = signature;
      logNotifEvent({
        at: now,
        kind: "detector-decision",
        provider: cfg.provider,
        path,
        sessionId: path ? sessionIdFromPath(cfg.provider, path) : null,
        decision: willFire ? "fire" : "suppress",
        reason,
        ...flags,
      });
    }

    if (!willFire) return;

    const responsePreview = cfg.shouldParsePreview() && tail
      ? cfg.parseAssistantText(tail)
      : "";

    // Spelled as the non-active path spells it, so two windows that
    // reach one completion by different paths claim the same dedup tag.
    const sessionId = path !== null ? sessionIdFromPath(cfg.provider, path) : "no-path";

    cfg.events.emit("session.responseComplete", {
      provider: cfg.provider,
      displayName: cfg.displayName,
      label: session.label,
      sessionTitle: session.sessionTitle,
      responsePreview,
      sessionId,
      completionMs: (tail !== null ? cfg.completedTurnAt(tail) : null) ?? completionTimestamp(tail, path, now),
    });
  };

  cfg.tokenService.subscribe(listener);
  return { dispose: () => cfg.tokenService.unsubscribe(listener) };
}

function drainNonActiveCompletions(cfg: ResponseCompleteDetectorConfig): void {
  // Called through the object. Pulled into a variable the method loses
  // its `this`, and provider activation crashes inside the service.
  const completions = cfg.tokenService.consumeNonActiveCompletions?.() ?? [];
  if (completions.length === 0) return;
  for (const completion of completions) {
    // The preview comes from the tail only while it still ends on this
    // completion. A later turn's text never stands in for it.
    const tail = cfg.shouldParsePreview() ? cfg.readTail(completion.transcriptPath) : null;
    const preview =
      tail !== null && cfg.completedTurnAt(tail) === completion.completedTurnAt
        ? cfg.parseAssistantText(tail)
        : "";
    cfg.events.emit("session.responseComplete", {
      provider: cfg.provider,
      displayName: cfg.displayName,
      label: completion.label,
      sessionTitle: completion.sessionTitle,
      responsePreview: preview,
      sessionId: completion.sessionId,
      completionMs: completion.completedTurnAt,
    });
    logNotifEvent({
      at: completion.completedAtMs,
      kind: "detector-decision",
      provider: cfg.provider,
      path: completion.transcriptPath,
      sessionId: completion.sessionId,
      decision: "fire",
      reason: "fire-non-active-completion",
      contextChanged: false,
      isIncrease: false,
      classifierDone: true,
      mtimeFresh: true,
      isPathSwitch: false,
      isNewPath: false,
    });
  }
}
