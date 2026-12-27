/** Puts the answer together that a finished turn gave. The final text counts before the pieces it came in. */

interface AgentMessageDelta {
  itemId: string;
  delta: string;
}

export interface TurnCompleted {
  turn: {
    id: string;
    status: "completed" | "interrupted" | "failed";
    items: Array<{ type: string; id: string; text?: string; status: string }>;
    error?: {
      message: string;
      codexErrorInfo?: string;
      additionalDetails?: string;
    } | null;
  };
}

type TurnOutcome =
  | { kind: "reply"; text: string }
  /** Not to be used as it is. The session's file may have the answer, and if not, the turn failed with this. */
  | { kind: "recover"; logLabel: string; failure: Error };

const EMPTY_REPLY_MESSAGE =
  'empty reply from Codex (the thread may be degraded. It rotates after repeated failures, or pick "Reset Codex Session" from the menu)';

export function accumulateDelta(itemText: Map<string, string>, params: unknown): void {
  const d = params as AgentMessageDelta;
  const prev = itemText.get(d.itemId) || "";
  itemText.set(d.itemId, prev + (d.delta || ""));
}

export function assembleTurnReply(
  c: TurnCompleted,
  itemText: Map<string, string>
): TurnOutcome {
  if (c.turn.status !== "completed") {
    // The work may be done all the same.
    const message = c.turn.error?.message ?? `turn ${c.turn.status}`;
    return {
      kind: "recover",
      logLabel: `turn/completed status=${c.turn.status}`,
      failure: new Error(message),
    };
  }

  const chunks: string[] = [];
  for (const item of c.turn.items) {
    if (item.type === "agentMessage" && item.text) chunks.push(item.text);
  }
  if (chunks.length === 0) {
    for (const text of itemText.values()) chunks.push(text);
  }
  const combined = chunks.join("\n").trim();
  if (combined.length === 0) {
    // The end can arrive before the answer is in it.
    return {
      kind: "recover",
      logLabel: "turn/completed empty items",
      failure: new Error(EMPTY_REPLY_MESSAGE),
    };
  }
  return { kind: "reply", text: combined };
}
