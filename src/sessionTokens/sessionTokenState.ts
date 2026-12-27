import type { SessionSource } from "../engine/contracts";
import type { TurnProgress } from "../shared/codexSessions/turnProgress";
import type { LastEntryKind } from "./service/turnState";

/** What a service knows of the session it follows. Claude's and Codex's say it the same way, and the widget
 * and the notifications go by it. */
export type SessionTokenState =
  /** The CLI was never used on this PC, so there's nothing to show. */
  | { status: "not-installed" }
  | { status: "no-session" }
  | { status: "waiting"; session: WaitingSession }
  | { status: "ok"; session: FollowedSession };

/** One that has no token count yet, as in its first turn. */
export interface WaitingSession {
  sessionId: string;
  /** When its file was last seen to grow, in ms. */
  lastActiveAt: number;
  turnState: LastEntryKind;
  /** Claude only: whether it's open, and in which process. */
  source?: SessionSource;
  pid?: number;
}

export interface FollowedSession extends WaitingSession {
  sessionTitle: string;
  /** The name of its folder. */
  label: string;
  modelId: string;
  /** What the newest turn ran at. Null when its file doesn't say. */
  effort: string | null;
  contextUsed: number;
  contextWindow: number;
  /** What the percentage is of. For Claude it's where it compacts, and for Codex all it can use. */
  ceiling: number;
  /** Codex leaves this much out on both sides of its own percentage. */
  baseline: number;
  /** Where it compacts by itself. */
  autoCompactAt: number;
  /** When its newest turn ended, in ms. Null while one runs. */
  completedTurnAt: number | null;
  /** The app it runs in tells the user itself when a turn is done. */
  selfAnnounced?: boolean;
  lastCompactAt: number | null;
  /** Until when it shows that a compaction is done. */
  compactFlashUntil: number | null;
  /** Null without a recent sample. */
  tokensPerSecond: number | null;
  /** The provider's sessions in this project that are open, and how many of them are in a turn. */
  openSessions: { total: number; inProgress: number };
  claudeTurn?: ClaudeTurn;
  codexTurn?: TurnProgress;
}

export interface ClaudeTurn {
  /** Of the newest answer. Null before the first one. */
  usage: UsageCounts | null;
  isThinking: boolean;
  /** What last happened to the prompt cache, in words for the tooltip. */
  cacheEvent: string;
}

/** The tokens of one answer. */
export interface UsageCounts {
  input: number;
  cacheCreation: number;
  cacheRead: number;
  output: number;
}
