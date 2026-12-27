/** When the usage services ask, and how long they put up with what. Both providers go by the same. */

const SECOND = 1_000;
const MINUTE = 60 * SECOND;

export const POLL_INTERVAL_MS = 122 * SECOND;

/** How long an answer of any window counts for all of them. It's a bit less than the time between two polls. */
export const SHARED_ANSWER_MS = 115 * SECOND;
/** The same for a failure. Signing in again ends it, and that should show soon in every window. */
export const SHARED_FAILURE_MS = 30 * SECOND;
/** How soon a window that starts asks after the last one did. */
export const FETCH_COOLDOWN_MS = 61 * SECOND;
/** Keeps windows apart that start together. */
export const STARTUP_JITTER_MS = 2 * SECOND;
/** A window that died while it asked holds the others up for this long. */
export const CLAIM_TTL_MS = 30 * SECOND;

/** After a 429 that names no time, and the most that one gets. FRICTION: a server in trouble has asked for 45
 * minutes, long after it was well again. */
export const RATE_LIMIT_BACKOFF_MS = 901 * SECOND;

/** The longest a failing service goes without asking. Another window's failure can be taken over again and
 * again, and then nobody would ever ask. */
export const RECOVERY_CEILING_MS = 15 * MINUTE;

/** The session was written to this recently, so the user is at work. */
export const ACTIVE_WITHIN_MS = 30 * SECOND;
/** How long a rate limit stands before the user's work may end it early, by how often that has failed. The
 * last is the whole wait, so then nothing is early any more. */
export const KICKSTART_AFTER_MS = [POLL_INTERVAL_MS + SECOND, 5 * MINUTE, 10 * MINUTE, RATE_LIMIT_BACKOFF_MS];

/** So many failures in a row show. The numbers from before stay until then. */
export const FAILURES_UNTIL_SHOWN = 3;
/** A network that's gone stays gone for a while, so it shows sooner, and is tried again as soon as the last
 * failure doesn't count any more. */
export const NETWORK_FAILURES_UNTIL_SHOWN = 2;
export const NETWORK_RETRY_MS = SHARED_FAILURE_MS + SECOND;
/** The same for a 429 while nobody works, which is about an hour. */
export const IDLE_RATE_LIMITS_UNTIL_SHOWN = 30;

/** How often to look for a CLI that isn't installed: often at first, and then ever more rarely. */
export function discoveryPauseMs(waitingForMs: number): number {
  if (waitingForMs < 5 * MINUTE) return MINUTE;
  return waitingForMs < 30 * MINUTE ? 5 * MINUTE : 15 * MINUTE;
}
