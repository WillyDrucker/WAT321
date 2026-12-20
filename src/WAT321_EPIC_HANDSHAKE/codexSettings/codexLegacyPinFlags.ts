import { existsSync, readFileSync, unlinkSync } from "node:fs";
import type { CodexEffortLevel } from "../../engine/bridgeTypes";
import { codexEffortFlagPath, codexModelFlagPath } from "../epicHandshakePaths";
import { isCodexEffortLevel } from "./codexEffortLevels";

/**
 * Readers for the retired per-workspace model and effort flags. A pin
 * lives on the session record, and these exist so the pin migration can
 * adopt a choice an existing user made, once, before the flags are
 * deleted. Nothing writes these files.
 */

export function readLegacyCodexModelFlag(wsHash: string): string | null {
  const path = codexModelFlagPath(wsHash);
  try {
    const raw = readFileSync(path, "utf8").trim();
    return raw.length > 0 ? raw : null;
  } catch {
    return null;
  }
}

export function readLegacyCodexEffortFlag(
  wsHash: string
): CodexEffortLevel | null {
  const path = codexEffortFlagPath(wsHash);
  try {
    const raw = readFileSync(path, "utf8").trim();
    return isCodexEffortLevel(raw) ? raw : null;
  } catch {
    return null;
  }
}

/** Delete both flags once the record has absorbed them. A failure only
 * means the migration runs again, and it changes nothing the second
 * time. */
export function clearLegacyCodexPinFlags(wsHash: string): void {
  for (const path of [codexModelFlagPath(wsHash), codexEffortFlagPath(wsHash)]) {
    try {
      if (existsSync(path)) unlinkSync(path);
    } catch {
      // best-effort
    }
  }
}
