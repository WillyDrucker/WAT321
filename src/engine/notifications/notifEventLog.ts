import { join } from "node:path";
import type { ProviderKey, SessionSource } from "../contracts";
import { appendBoundedLog } from "../fs/boundedLog";
import { clientStateDir } from "../openWorkspace";

/**
 * Every decision on the way to a toast, one JSON object a line. It answers why a toast didn't come hours ago,
 * and never holds a word of a session.
 */

const LOG_FILE = "notification-events.jsonl";
const LOG_MAX_BYTES = 1_000_000;

/** What became of a finished turn: announced, too old to be news, or left to the session's own app. */
export type TurnDecision = "announce" | "old" | "its-app-does";

type NotifEvent = { at: number; provider: ProviderKey } & (
  | {
      kind: "session-switch";
      fromSessionId: string | null;
      toSessionId: string | null;
      /** How the new session was found. */
      source: SessionSource | "rollout-scan";
    }
  | {
      kind: "turn-finished";
      sessionId: string;
      completedTurnAt: number;
      /** True for the session the widget follows. */
      followed: boolean;
      decision: TurnDecision;
    }
  | { kind: "dedup-decision"; sessionId: string; completionBucket: number; claimed: boolean }
  | { kind: "notifier-decision"; sessionId: string; mode: string; outcome: string; focused: boolean }
);

export function logNotifEvent(event: NotifEvent): void {
  appendBoundedLog(join(clientStateDir(), LOG_FILE), `${JSON.stringify(event)}\n`, LOG_MAX_BYTES);
}
