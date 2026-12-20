import { listKnownCodexEffortLevels } from "../../shared/providers/codex/models";

/**
 * Tells a real reasoning-effort level from garbage in a stored value.
 * It does not say a model offers the level. The effort picker owns
 * that, by listing only what the selected model advertises.
 */

/** The levels Codex has shipped, as a floor under whatever the running
 * Codex reports. A stored effort is read before the catalog has loaded
 * in a fresh window, and a check against the live list alone would
 * drop a saved level there and quietly lower the user's reasoning
 * depth. A level the model rejects fails as a turn error the user can
 * see. */
const BUILTIN_EFFORTS: ReadonlySet<string> = new Set<string>([
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
  "ultra",
  "persistent",
]);

export function isCodexEffortLevel(value: string): boolean {
  if (value.length === 0) return false;
  if (BUILTIN_EFFORTS.has(value)) return true;
  return listKnownCodexEffortLevels().has(value);
}
