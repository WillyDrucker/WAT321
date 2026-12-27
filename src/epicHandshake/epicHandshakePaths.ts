import { join } from "node:path";
import { EPIC_HANDSHAKE_DIR } from "../engine/wat321Paths";

/** The files by which windows and turns tell each other what goes on, one of each kind per project. */

/** For the clipboard script. The bridge's server has a folder of its own. */
export const BIN_DIR = join(EPIC_HANDSHAKE_DIR, "bin");

export function inFlightFlagPath(wsHash: string): string {
  return join(EPIC_HANDSHAKE_DIR, `in-flight.${wsHash}.flag`);
}
export function processingFlagPath(wsHash: string): string {
  return join(EPIC_HANDSHAKE_DIR, `processing.${wsHash}.flag`);
}
export function cancelFlagPath(wsHash: string): string {
  return join(EPIC_HANDSHAKE_DIR, `cancel.${wsHash}.flag`);
}
export function waitModeFlashFlagPath(wsHash: string): string {
  return join(EPIC_HANDSHAKE_DIR, `wait-mode-flash.${wsHash}.flag`);
}

/** Codex tells of its finished turn a moment after the bridge has delivered it. This keeps that from being a
 * second notification. */
export function suppressCodexToastFlagPath(wsHash: string): string {
  return join(EPIC_HANDSHAKE_DIR, `suppress-codex-toast.${wsHash}.flag`);
}

/** There while Codex may write in this project. It's read for each turn. */
export function codexSandboxFlagPath(wsHash: string): string {
  return join(EPIC_HANDSHAKE_DIR, `codex-sandbox.${wsHash}.flag`);
}

/** There once the user picked a sandbox. From then on the menu no longer calls it the default. */
export function codexSandboxTouchedFlagPath(wsHash: string): string {
  return join(EPIC_HANDSHAKE_DIR, `codex-sandbox-touched.${wsHash}.flag`);
}
