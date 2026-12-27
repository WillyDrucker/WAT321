/** What the last line of a session file says about its turn. */
export type LastEntryKind =
  /** A prompt, or what a tool returned. The model is next. */
  | "user"
  /** A tool runs, or the model still thinks. */
  | "assistant-pending"
  /** The answer. Only this one is worth a notification. */
  | "assistant-done"
  /** A compaction. The work goes on after it, so nothing is done. */
  | "compact-end"
  /** The user stopped it. */
  | "interrupted"
  /** Nobody can tell, and it counts as idle. */
  | "unknown";

/** `completedAt` is the time on the line that ended the turn, in ms. Every window reads the same one, so it
 * names the turn. Null while one runs. */
export interface TurnReading {
  kind: LastEntryKind;
  completedAt: number | null;
}

export function isTurnInFlight(kind: LastEntryKind): boolean {
  return kind === "user" || kind === "assistant-pending";
}

/** For a file that isn't there yet, or can't be read. */
export const UNREAD_TURN: TurnReading = { kind: "unknown", completedAt: null };
