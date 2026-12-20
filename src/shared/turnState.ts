/**
 * How the last entry of a session transcript classifies. Both
 * providers' classifiers produce it, and the session-token widgets, the
 * transcript discovery, and the completion trackers read it.
 */
export type LastEntryKind =
  /** A user message, a prompt or a tool result. The model is about to
   * respond. */
  | "user"
  /** An assistant message with an unresolved tool call. The model is
   * waiting on the tool. */
  | "assistant-pending"
  /** An assistant text message. The turn is complete, and this is the
   * state a completion notification fires on. */
  | "assistant-done"
  /** A compact summary marker, auto or manual. The widget reads it as
   * idle, and no notification fires, because the task is not done: the
   * context was only rotated. */
  | "compact-end"
  /** The user-interrupt marker (Esc or Ctrl+C). The widget reads it as
   * idle, and no notification fires, because the user aborted. */
  | "interrupted"
  /** Not classifiable: an empty tail, unparseable, or an unknown type.
   * Callers read it as idle, so a broken scan never blocks for good. */
  | "unknown";

/** A tail's turn: how its newest settling entry classifies, and for a
 * completed turn, the time on the entry that completed it. That time
 * names the completion the same way in every window, so it is the
 * completion's identity. Null without a completed turn or a time. */
export interface TurnReading {
  kind: LastEntryKind;
  completedAt: number | null;
}

/** The time on a transcript or rollout entry, or null without one. */
export function entryTimeMs(entry: Record<string, unknown>): number | null {
  const ms = typeof entry.timestamp === "string" ? Date.parse(entry.timestamp) : NaN;
  return Number.isFinite(ms) ? ms : null;
}

/** True while a turn is under way: the model owes a response, or is
 * waiting on a tool. */
export function isTurnInFlight(kind: LastEntryKind): boolean {
  return kind === "user" || kind === "assistant-pending";
}
