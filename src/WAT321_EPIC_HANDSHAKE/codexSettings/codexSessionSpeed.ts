import { codexModelOffersServiceTier } from "../../shared/providers/codex/models";
import {
  loadBridgeThreadRecord,
  loadBridgeThreadRecordIfExists,
  saveBridgeThreadRecord,
} from "../codexThread/threadRecord";
import { readSessionPin } from "./codexSessionSettings";

/**
 * The session's speed tier: standard, or a faster tier its model
 * offers. It is stored on the session record beside model and effort.
 * The tier always goes on the wire, with standard sent as `default`,
 * because Codex takes an omitted tier from `config.toml` and the menu
 * would then show one speed while turns ran another. A stored tier
 * counts only while the session's model offers it: Codex drops an id
 * it does not know with no error.
 */

/** The wire value for standard speed. */
export const STANDARD_SERVICE_TIER = "default";

/** The tier to send for a model and a stored choice. */
export function serviceTierFor(
  model: string | null,
  stored: string | null | undefined
): string {
  if (typeof stored !== "string" || stored.length === 0) return STANDARD_SERVICE_TIER;
  if (model === null || !codexModelOffersServiceTier(model, stored)) {
    return STANDARD_SERVICE_TIER;
  }
  return stored;
}

/** The tier this workspace's session runs, exactly as sent on the wire.
 * A turn passes the model it names, so the tier is checked against that
 * model and not the one the menus show. */
export function readSessionServiceTier(workspacePath: string, model?: string | null): string {
  const stored = loadBridgeThreadRecordIfExists(workspacePath)?.serviceTier;
  return serviceTierFor(model !== undefined ? model : readSessionPin(workspacePath).model, stored);
}

/** Pin a tier onto this workspace's session, null for standard. Leaves
 * `pinResolved` alone: a speed choice says nothing about the model, and
 * marking it decided would skip the legacy migration that recovers it. */
export function writeSessionServiceTier(workspacePath: string, tier: string | null): void {
  const record = loadBridgeThreadRecord(workspacePath);
  saveBridgeThreadRecord({ ...record, serviceTier: tier });
}
