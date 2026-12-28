import type { CodexEffortLevel } from "../../engine/bridgeTypes";
import {
  getCodexModelInfo,
  knownFacts,
  type CodexModelFacts,
} from "../../shared/providers/codex/models";
import {
  loadBridgeThreadRecord,
  saveBridgeThreadRecord,
  type BridgeThreadRecord,
} from "../codexThread/threadRecord";

/**
 * The model, effort and speed of a bridge session. It starts with what Codex recommends and keeps that.
 * FRICTION: Codex itself forgets them, and then goes by its `config.toml`, which is for the whole computer. So
 * every turn names all three.
 */

/** For work of hours. Codex says nothing while it waits in between, so such a turn has no time limit. */
export const PERSISTENT_EFFORT: CodexEffortLevel = "persistent";

/** Codex's own name for the normal speed. */
const STANDARD_SERVICE_TIER = "default";

/** What a turn asks for. A null leaves the choice to Codex. */
interface CodexSessionPin {
  model: string | null;
  effort: CodexEffortLevel | null;
  serviceTier: string;
}

type Picks = Pick<BridgeThreadRecord, "model" | "effort" | "serviceTier">;

/** What a session with these picks runs. An effort or speed stays until it's known that the model doesn't
 * have it. */
export function resolvePin(picks: Picks, facts: CodexModelFacts): CodexSessionPin {
  const info = picks.model === null ? facts.recommended : facts.describe(picks.model);
  const model = picks.model ?? info?.slug ?? null;
  if (model === null) return { model: null, effort: null, serviceTier: STANDARD_SERVICE_TIER };

  const levels = info?.supportedEfforts ?? [];
  const keepsEffort = levels.length === 0 || levels.some((l) => l.effort === picks.effort);
  const keepsTier = info === null || info.serviceTiers.some((t) => t.id === picks.serviceTier);
  return {
    model,
    effort: (keepsEffort ? picks.effort : null) ?? info?.defaultEffort ?? null,
    serviceTier: (keepsTier ? picks.serviceTier : null) ?? STANDARD_SERVICE_TIER,
  };
}

/** For the menus. */
export function readSessionPin(workspacePath: string): CodexSessionPin {
  return resolvePin(loadBridgeThreadRecord(workspacePath), knownFacts());
}

/** True for what a new session would run too. */
export function isRecommendedPin(pin: CodexSessionPin): boolean {
  const recommended = resolvePin({ model: null, effort: null, serviceTier: null }, knownFacts());
  return (
    recommended.model !== null &&
    pin.model === recommended.model &&
    pin.effort === recommended.effort &&
    pin.serviceTier === recommended.serviceTier
  );
}

// These say false when the pick couldn't be saved.

/** The effort and speed come along when the new model is known to have them. */
export function writeSessionModel(workspacePath: string, model: string): boolean {
  const record = loadBridgeThreadRecord(workspacePath);
  const isDescribed = getCodexModelInfo(model) !== null;
  const { effort, serviceTier } = resolvePin(
    { model, effort: isDescribed ? record.effort : null, serviceTier: isDescribed ? record.serviceTier : null },
    knownFacts()
  );
  return saveBridgeThreadRecord({
    ...record,
    model,
    effort,
    serviceTier: serviceTier === STANDARD_SERVICE_TIER ? null : serviceTier,
  });
}

/** With null the model's own default. */
export function writeSessionEffort(workspacePath: string, effort: CodexEffortLevel | null): boolean {
  return saveBridgeThreadRecord({ ...loadBridgeThreadRecord(workspacePath), effort });
}

/** With null the normal speed. */
export function writeSessionServiceTier(workspacePath: string, serviceTier: string | null): boolean {
  return saveBridgeThreadRecord({ ...loadBridgeThreadRecord(workspacePath), serviceTier });
}
