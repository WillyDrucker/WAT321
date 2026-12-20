/**
 * Timing constants for Codex reply waits.
 */

export const POLL_INTERVAL_MS = 500;
/** A turn counts as alive while its heartbeat is fresher than this. The
 * extension's dispatcher restamps a live turn's heartbeat every minute,
 * so one late restamp does not read as a dead turn. */
export const ADAPTIVE_STALE_MS = 120_000;
/** An adaptive wait's ceiling when the caller names none. */
export const ADAPTIVE_DEFAULT_CEILING_MS = 10 * 60_000;
/** The longest an adaptive wait runs, whatever `timeout_sec` asks for.
 * Mirrors the dispatcher's adaptive cap in
 * `src/WAT321_EPIC_HANDSHAKE/codexTurn/turnRunner.ts`, so neither side
 * cuts the turn before the other. */
export const ADAPTIVE_HARD_CEILING_MS = 30 * 60_000;
