import { readFileSync } from "node:fs";
import type { ProviderKey } from "./contracts";
import { appendBoundedLog } from "./fs/boundedLog";

/**
 * A bounded JSONL log of one provider's usage-service state changes in
 * one workspace. The in-memory diagnostics clear on a good fetch, so
 * this is what lets the health command show a park and its wake after
 * the widget has already recovered. Best-effort: a write that fails is
 * dropped, and a missing or corrupt file reads as empty.
 */

export type TransitionStatus =
  | "loading"
  | "ok"
  | "rate-limited"
  | "no-auth"
  | "token-expired"
  | "offline"
  | "error"
  | "not-connected";

export type TransitionReason =
  | "fetch-attempted"
  | "fetch-ok"
  | "fetch-429-absorbed"
  | "fetch-429-parked"
  | "fetch-429-strike-retry"
  | "fetch-auth-error"
  | "fetch-network-error"
  | "fetch-other-error"
  | "wake-from-park"
  | "auth-missing"
  | "auth-dir-vanished"
  | "discovery-recovered"
  | "cache-adopted"
  | "recovery-ceiling-hit";

interface TransitionRecord {
  at: number;
  provider: ProviderKey;
  from: TransitionStatus;
  to: TransitionStatus;
  reason: TransitionReason;
  isColdStart?: boolean;
  consecutiveColdStartAbsorbs?: number;
  consecutiveFailedKickstarts?: number;
  retryAfterMs?: number;
  serverMessage?: string;
  /** Time since the session last wrote, or null with no session
   * resolved. Past `KICKSTART_ACTIVITY_WINDOW_MS` at an absorb or a park
   * it explains a widget that did not kickstart: typing in the input box
   * is not a transcript write. */
  idleForMs?: number | null;
  /** The poll cadence when the record was written. A park raises it to
   * the retry delay. */
  pollIntervalMs?: number;
  /** Age of the cross-window cache entry, on `cache-adopted` only. It
   * tells a fresh entry another window wrote from this window's own
   * stale one. */
  cacheAgeMs?: number;
}

/** Room for a few hundred records. The health command shows the last
 * few dozen. */
const TRANSITION_LOG_MAX_BYTES = 64 * 1024;
const SERVER_MESSAGE_MAX = 120;

function truncateServerMessage(msg: string | undefined): string | undefined {
  if (msg === undefined) return undefined;
  if (msg.length <= SERVER_MESSAGE_MAX) return msg;
  return `${msg.slice(0, SERVER_MESSAGE_MAX)}...`;
}

export function logTransition(filePath: string, record: TransitionRecord): void {
  const normalized: TransitionRecord = {
    ...record,
    serverMessage: truncateServerMessage(record.serverMessage),
  };
  appendBoundedLog(filePath, `${JSON.stringify(normalized)}\n`, TRANSITION_LOG_MAX_BYTES);
}

/** The newest `limit` transitions, oldest first. Malformed lines are
 * skipped. */
export function readRecentTransitions(
  filePath: string,
  limit: number
): TransitionRecord[] {
  let lines: string[];
  try {
    lines = readFileSync(filePath, "utf8").split("\n").filter((l) => l.length > 0);
  } catch {
    return [];
  }
  const out: TransitionRecord[] = [];
  for (const line of lines.slice(-limit)) {
    try {
      const parsed = JSON.parse(line) as TransitionRecord;
      if (
        typeof parsed.at === "number" &&
        typeof parsed.from === "string" &&
        typeof parsed.to === "string"
      ) {
        out.push(parsed);
      }
    } catch {
      // a torn or hand-edited line
    }
  }
  return out;
}
