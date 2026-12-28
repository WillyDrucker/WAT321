import { join } from "node:path";
import type { ProviderKey } from "./contracts";
import { appendBoundedLog } from "./fs/boundedLog";
import { readTail } from "./fs/fileReaders";
import { jsonLines, numberIn, textIn, type JsonObject } from "./json";
import { clientStateDir } from "./openWorkspace";
import type { ServiceState } from "./serviceTypes";

/**
 * What a usage service went through, one JSON object a line. The item is back to normal by the time somebody
 * asks, so this is where the health command finds a rate limit and how it ended.
 */

type TransitionStatus = ServiceState<unknown>["status"];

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
  /** How long the session had been quiet, or null without one. It explains why the service didn't ask again:
   * typing alone writes nothing. */
  idleForMs?: number | null;
  /** How old the numbers were that another window had fetched. Only with `cache-adopted`. */
  cacheAgeMs?: number;
}

/** A few hundred of them. */
const MOST_BYTES = 64 * 1024;
const LONGEST_MESSAGE = 120;

const logPath = (provider: ProviderKey): string => join(clientStateDir(), `${provider}-usage-transitions.jsonl`);

export function logTransition(record: TransitionRecord): void {
  const { serverMessage: said } = record;
  const serverMessage = said !== undefined && said.length > LONGEST_MESSAGE ? `${said.slice(0, LONGEST_MESSAGE)}...` : said;
  appendBoundedLog(logPath(record.provider), `${JSON.stringify({ ...record, serverMessage })}\n`, MOST_BYTES);
}

/** The newest ones, the oldest of them first. */
export function readRecentTransitions(provider: ProviderKey, limit: number): TransitionRecord[] {
  const entries = [...jsonLines(readTail(logPath(provider), MOST_BYTES) ?? "")];
  return entries.filter(isTransition).slice(-limit);
}

function isTransition(entry: JsonObject): entry is JsonObject & TransitionRecord {
  return numberIn(entry, "at") !== null && textIn(entry, "from") !== null && textIn(entry, "to") !== null;
}
