import { join } from "node:path";
import { EPIC_HANDSHAKE_DIR } from "../engine/wat321Paths";

/**
 * Where the Epic Handshake tier keeps its own state: the mailbox
 * folders and the flag files, all under `EPIC_HANDSHAKE_DIR`. The MCP
 * runtime mirrors this file in
 * `WAT321_MCP_SERVER/bin/epicHandshakePaths.mjs`.
 */

/** Inbox and sent roots. Envelopes sit one level down, in a folder per
 * workspace, so two windows never race on a shared folder. The bare
 * roots are for housekeeping that walks every workspace. */
export const INBOX_CLAUDE_ROOT = join(EPIC_HANDSHAKE_DIR, "inbox", "claude");
export const INBOX_CODEX_ROOT = join(EPIC_HANDSHAKE_DIR, "inbox", "codex");
const SENT_CLAUDE_ROOT = join(EPIC_HANDSHAKE_DIR, "sent", "claude");
const SENT_CODEX_ROOT = join(EPIC_HANDSHAKE_DIR, "sent", "codex");

/** Per-workspace inbox and sent folders, keyed by `workspaceHash`, the
 * key every other per-workspace file here carries. */
export function inboxCodexDir(wsHash: string): string {
  return join(INBOX_CODEX_ROOT, wsHash);
}
export function inboxClaudeDir(wsHash: string): string {
  return join(INBOX_CLAUDE_ROOT, wsHash);
}
export function sentCodexDir(wsHash: string): string {
  return join(SENT_CODEX_ROOT, wsHash);
}
export function sentClaudeDir(wsHash: string): string {
  return join(SENT_CLAUDE_ROOT, wsHash);
}

/** Where the clipboard-staging helper is installed. The MCP server has
 * a folder of its own. */
export const BIN_DIR = join(EPIC_HANDSHAKE_DIR, "bin");

/** Turn flags, one per workspace, so a turn, a pause, or a wait-mode
 * toggle in one window never shows in another. */
export function inFlightFlagPath(wsHash: string): string {
  return join(EPIC_HANDSHAKE_DIR, `in-flight.${wsHash}.flag`);
}
export function processingFlagPath(wsHash: string): string {
  return join(EPIC_HANDSHAKE_DIR, `processing.${wsHash}.flag`);
}
export function returningFlagPath(wsHash: string): string {
  return join(EPIC_HANDSHAKE_DIR, `returning.${wsHash}.flag`);
}
export function cancelFlagPath(wsHash: string): string {
  return join(EPIC_HANDSHAKE_DIR, `cancel.${wsHash}.flag`);
}
export function waitModeFlashFlagPath(wsHash: string): string {
  return join(EPIC_HANDSHAKE_DIR, `wait-mode-flash.${wsHash}.flag`);
}

/** Written when a bridge turn delivers, and consumed by the toast
 * notifier when Codex's own completion event for that turn arrives, so
 * the turn does not raise a second toast. It outlives the returning
 * flag, since that event can land after the flag has cleared. */
export function suppressCodexToastFlagPath(wsHash: string): string {
  return join(EPIC_HANDSHAKE_DIR, `suppress-codex-toast.${wsHash}.flag`);
}

/** Present when this workspace's Codex turns run with full access and
 * not the read-only default. Read on every turn, so a toggle applies to
 * the next prompt. */
export function codexSandboxFlagPath(wsHash: string): string {
  return join(EPIC_HANDSHAKE_DIR, `codex-sandbox.${wsHash}.flag`);
}

/** Present once the user has set the sandbox for this workspace,
 * whichever way. The picker tags only an untouched setting as the
 * default. Nothing deletes it short of a Reset. */
export function codexSandboxTouchedFlagPath(wsHash: string): string {
  return join(EPIC_HANDSHAKE_DIR, `codex-sandbox-touched.${wsHash}.flag`);
}

/** RETIRED per-workspace model override, body the bare slug. The
 * session's own record carries the model now. Nothing writes this file:
 * the pin migration reads it once and then deletes it, and both need to
 * name it. */
export function codexModelFlagPath(wsHash: string): string {
  return join(EPIC_HANDSHAKE_DIR, `codex-model.${wsHash}.flag`);
}

/** RETIRED per-workspace reasoning-effort override, body the bare
 * level. Same migration path as the model flag above. */
export function codexEffortFlagPath(wsHash: string): string {
  return join(EPIC_HANDSHAKE_DIR, `codex-effort.${wsHash}.flag`);
}

/** Root-level flags from before flags were per workspace. The
 * activate-time sweep removes them, and nothing reads them. */
export const LEGACY_FLAG_PATHS: readonly string[] = [
  join(EPIC_HANDSHAKE_DIR, "in-flight.flag"),
  join(EPIC_HANDSHAKE_DIR, "processing.flag"),
  join(EPIC_HANDSHAKE_DIR, "returning.flag"),
  join(EPIC_HANDSHAKE_DIR, "cancel.flag"),
  join(EPIC_HANDSHAKE_DIR, "wait-mode-flash.flag"),
  join(EPIC_HANDSHAKE_DIR, "fire-and-forget.flag"),
  join(EPIC_HANDSHAKE_DIR, "adaptive.flag"),
  join(EPIC_HANDSHAKE_DIR, "paused.flag"),
];

/** Present while fire-and-forget is this workspace's wait mode. The MCP
 * server reads it when a call names no mode. It lasts one session:
 * activation clears it. */
export function fireAndForgetFlagPath(wsHash: string): string {
  return join(EPIC_HANDSHAKE_DIR, `fire-and-forget.${wsHash}.flag`);
}

/** Present while this workspace's bridge is paused, body an ISO
 * timestamp. The dispatcher then leaves new prompts unread. Kept across
 * restarts. */
export function pausedFlagPath(wsHash: string): string {
  return join(EPIC_HANDSHAKE_DIR, `paused.${wsHash}.flag`);
}

/** Present while adaptive is this workspace's wait mode: the MCP server
 * then waits for as long as the turn's heartbeat stays fresh. Kept
 * across restarts. */
export function adaptiveFlagPath(wsHash: string): string {
  return join(EPIC_HANDSHAKE_DIR, `adaptive.${wsHash}.flag`);
}

/** The sidecar the MCP server writes while a call blocks on a Codex
 * reply, and clears when the wait ends. This tier only reads it,
 * through `codexTurn/waitStatus.ts`. */
export function waitStatusPath(wsHash: string): string {
  return join(EPIC_HANDSHAKE_DIR, `wait-status.${wsHash}.json`);
}
