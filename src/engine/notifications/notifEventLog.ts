import { join } from "node:path";
import type { ProviderKey, SessionSource } from "../contracts";
import { appendBoundedLog } from "../fs/boundedLog";
import { clientStateDir } from "../wat321Paths";

/**
 * [WAT-DEBUG] JSONL log of every decision on the notification path, at
 * `<clientStateDir>/notification-events.jsonl`. It answers why a toast
 * did not fire hours ago, after the in-memory ring is long gone. Every
 * `logNotifEvent` call belongs to this surface, so a search for
 * `logNotifEvent` or `[WAT-DEBUG]` lists all of it.
 */

const EVENT_LOG_FILENAME = "notification-events.jsonl";
const EVENT_LOG_MAX_BYTES = 1_000_000;

type NotifEventKind =
  | "session-switch"
  | "detector-decision"
  | "dedup-decision"
  | "notifier-decision";

/** Why the response-complete detector fired or held. The detector
 * tells the two apart by the `fire-` prefix. */
export type DetectorReason =
  | "fire-context-increase"
  | "fire-done-transition"
  | "fire-path-switch-completion"
  | "fire-non-active-completion"
  | "suppress-self-announced"
  | "suppress-first-read"
  | "suppress-mtime-stale"
  | "suppress-no-trigger";

interface BaseEvent {
  at: number;
  kind: NotifEventKind;
}

interface SessionSwitchEvent extends BaseEvent {
  kind: "session-switch";
  provider: ProviderKey;
  fromPath: string | null;
  toPath: string | null;
  /** The session ids of the two paths, so a reader can search by id
   * without parsing file names. */
  fromSessionId: string | null;
  toSessionId: string | null;
  /** Where the new path came from: a live process, the last known
   * session, or a Codex rollout scan. */
  source: SessionSource | "rollout-scan";
}

interface DetectorDecisionEvent extends BaseEvent {
  kind: "detector-decision";
  provider: ProviderKey;
  path: string | null;
  sessionId: string | null;
  decision: "fire" | "suppress";
  reason: DetectorReason;
  contextChanged: boolean;
  isIncrease: boolean;
  classifierDone: boolean;
  mtimeFresh: boolean;
  isPathSwitch: boolean;
  isNewPath: boolean;
}

interface DedupDecisionEvent extends BaseEvent {
  kind: "dedup-decision";
  provider: ProviderKey;
  sessionId: string;
  completionBucket: number;
  claimed: boolean;
}

interface NotifierDecisionEvent extends BaseEvent {
  kind: "notifier-decision";
  provider: ProviderKey;
  sessionId: string;
  mode: string;
  outcome: string;
  focused: boolean;
}

type NotifEvent =
  | SessionSwitchEvent
  | DetectorDecisionEvent
  | DedupDecisionEvent
  | NotifierDecisionEvent;

/** Append one event. Best-effort, so a disk problem never disturbs
 * the notification path itself. */
export function logNotifEvent(event: NotifEvent): void {
  appendBoundedLog(
    join(clientStateDir(), EVENT_LOG_FILENAME),
    `${JSON.stringify(event)}\n`,
    EVENT_LOG_MAX_BYTES
  );
}
