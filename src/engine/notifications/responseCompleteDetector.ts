import type * as vscode from "vscode";
import type { ProviderKey } from "../contracts";
import type { EventHub } from "../eventHub";
import { logNotifEvent, type TurnDecision } from "./notifEventLog";

/**
 * Announces every finished turn once, as `session.responseComplete`. A turn is known by the time on the
 * entry that completed it, which every window reads alike. How to read a provider's transcript is passed
 * in, so the engine knows no provider.
 */

/** A turn that ended longer ago is no news, such as the last one of a session that was just picked up. */
const NEWS_MS = 30_000;

/** A finished turn of a session. */
export interface FinishedTurn {
  sessionId: string;
  transcriptPath: string;
  label: string;
  sessionTitle: string;
  /** The time on the entry that completed it. */
  completedTurnAt: number;
}

interface FollowedSession {
  sessionId: string;
  label: string;
  sessionTitle: string;
  /** Null while a turn runs. */
  completedTurnAt: number | null;
  /** True when the app the session runs in notifies the user itself. */
  selfAnnounced?: boolean;
}

type SessionState =
  | { status: "ok"; session: FollowedSession }
  | { status: "not-installed" | "no-session" | "waiting" };

interface ResponseCompleteDetectorConfig {
  provider: ProviderKey;
  displayName: string;
  tokenService: {
    subscribe(listener: (state: SessionState) => void): void;
    unsubscribe(listener: (state: SessionState) => void): void;
    getActiveTranscriptPath(): string | null;
    /** The turns that finished in other sessions since the last call. */
    takeOtherFinishedTurns(): FinishedTurn[];
  };
  readTail(path: string): string | null;
  parseAssistantText(tail: string): string;
  completedTurnAt(tail: string): number | null;
  /** False while notifications are off, which saves reading the preview. */
  shouldParsePreview(): boolean;
  events: EventHub;
}

export function detectResponseComplete(cfg: ResponseCompleteDetectorConfig): vscode.Disposable {
  /** Each session's newest finished turn, whether it was announced or not. */
  const newestTurnAt = new Map<string, number>();

  const settle = (turn: FinishedTurn, decision: TurnDecision, followed: boolean): void => {
    newestTurnAt.set(turn.sessionId, turn.completedTurnAt);
    logNotifEvent({
      at: Date.now(),
      kind: "turn-finished",
      provider: cfg.provider,
      sessionId: turn.sessionId,
      completedTurnAt: turn.completedTurnAt,
      followed,
      decision,
    });
    if (decision !== "announce") return;
    const tail = cfg.shouldParsePreview() ? cfg.readTail(turn.transcriptPath) : null;
    // A later turn's text never stands in for this one's.
    const showsTurn = tail !== null && cfg.completedTurnAt(tail) === turn.completedTurnAt;
    cfg.events.emit("session.responseComplete", {
      provider: cfg.provider,
      displayName: cfg.displayName,
      label: turn.label,
      sessionTitle: turn.sessionTitle,
      responsePreview: showsTurn ? cfg.parseAssistantText(tail) : "",
      sessionId: turn.sessionId,
      completionMs: turn.completedTurnAt,
    });
  };

  const listener = (state: SessionState): void => {
    // First, so a followed session that waits or is gone never holds another one's turn back.
    for (const turn of cfg.tokenService.takeOtherFinishedTurns()) settle(turn, "announce", false);

    const transcriptPath = cfg.tokenService.getActiveTranscriptPath();
    if (state.status !== "ok" || transcriptPath === null) return;
    const { completedTurnAt, selfAnnounced, ...session } = state.session;
    if (completedTurnAt === null || completedTurnAt <= (newestTurnAt.get(session.sessionId) ?? 0)) return;
    const decision = selfAnnounced ? "its-app-does" : Date.now() - completedTurnAt > NEWS_MS ? "old" : "announce";
    settle({ ...session, transcriptPath, completedTurnAt }, decision, true);
  };

  cfg.tokenService.subscribe(listener);
  return { dispose: () => cfg.tokenService.unsubscribe(listener) };
}
