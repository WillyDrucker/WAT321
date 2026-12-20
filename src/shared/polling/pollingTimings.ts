/**
 * Timing and protocol constants shared by every usage polling service.
 * Kept in one place so tuning is centralized and two services cannot drift
 * out of sync on the hot path.
 */

/** Minimum interval between API polls per instance. */
export const POLL_INTERVAL_MS = 122_000;

/** Session-token poll cadence, a local file read and not an API call.
 * The watcher reports appends at once, so this is the safety net for a
 * missed notification, and it keeps the TPS counter moving in a turn. */
export const SESSION_TOKEN_POLL_MS = 3_000;

/** How often a session-token service rediscovers its transcript from
 * scratch, whether or not the watcher fired. */
export const SESSION_TOKEN_RESCAN_MS = 51_000;

/** Backoff after a 429 that names no wait, and the cap on one that
 * does. Constraint: a failing edge can ask for an absurd wait (45
 * minutes was seen), which would park the widget long after the API
 * recovered. */
export const RATE_LIMIT_BACKOFF_MS = 901_000;

/** The longest a failing state goes without a real fetch attempt. A
 * watchdog enforces it apart from the poll loop, because adopting
 * another window's cache can keep resetting a park or re-serving a
 * stale `token-expired`, and a timer can stall. */
export const RECOVERY_CEILING_MS = 15 * 60_000;

/** The watchdog's tick, which bounds how late the ceiling can fire. */
export const RECOVERY_TICK_MS = 60_000;

/** How long a fresh park lasts before activity may wake it: one poll
 * cycle and a second, so a kickstart never lands inside the first
 * natural retry. */
const KICKSTART_MIN_PARK_MS = POLL_INTERVAL_MS + 1_000;

/** A transcript written within this window means the user is working,
 * which makes a rate-limit park worth retrying early. */
export const KICKSTART_ACTIVITY_WINDOW_MS = 30_000;

/** Minimum park before a kickstart, indexed by failed kickstart rounds
 * and clamped to the last step. That step equals the full backoff, so
 * by then the kickstart is off and the park timer drives retries. A
 * good fetch returns the index to 0. */
export const KICKSTART_ESCALATION_MS: readonly number[] = [
  KICKSTART_MIN_PARK_MS,
  300_000,
  600_000,
  RATE_LIMIT_BACKOFF_MS,
];

/** Minimum time between fetches before another instance can take the claim. */
export const FETCH_COOLDOWN_MS = 61_000;

/** Shared cache freshness window for OK and rate-limited states. */
export const CACHE_FRESHNESS_OK_MS = 115_000;

/** Shared cache freshness window for auth and error states. Shorter, so
 * another window rechecks soon after the user fixes credentials or a
 * transient failure clears. */
export const CACHE_FRESHNESS_ERROR_MS = 30_000;

/** How long a stale claim file is tolerated before another instance reclaims. */
export const CLAIM_TTL_MS = 30_000;

/** HTTPS request timeout for usage API calls. */
export const REQUEST_TIMEOUT_MS = 10_000;

/** Status codes treated as auth failures. */
export const AUTH_ERROR_CODES: ReadonlySet<number> = new Set([401, 403]);

/** Startup jitter to stagger simultaneous instance starts. */
export const STARTUP_JITTER_MS = 5_000;

/** How many consecutive failures before surfacing an error to the user. */
export const ERROR_ABSORPTION_THRESHOLD = 3;

/** Network errors (DNS, reset, timeout) usually repeat, so they absorb
 * fewer attempts than HTTP errors: one more try shows as the spinner,
 * the second shows offline. */
export const NETWORK_ERROR_ABSORPTION_THRESHOLD = 2;

/** Retry cadence while a network error is absorbed. The normal poll
 * cadence would hold the spinner for minutes, and this lands the second
 * try within about half a minute. */
export const NETWORK_ERROR_RETRY_MS = 30_000;

/** Idle-tagged 429s absorbed in a row, with the last good numbers still
 * showing, before the widget parks as "Idle". At the normal cadence that
 * is about an hour away from the keyboard. A good poll clears the count. */
export const COLD_START_ABSORPTION_THRESHOLD = 30;

/** How often to look for a provider CLI that was not installed when the
 * extension started: often at first to catch a quick install, then
 * rarely for a user who never installs it. */
interface DiscoveryBackoffStep {
  readonly untilMs: number;
  readonly intervalMs: number;
}

export const DISCOVERY_BACKOFF = [
  { untilMs: 5 * 60_000, intervalMs: 60_000 },
  { untilMs: 30 * 60_000, intervalMs: 5 * 60_000 },
  { untilMs: Infinity, intervalMs: 15 * 60_000 },
] as const satisfies readonly DiscoveryBackoffStep[];
