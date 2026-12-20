import type { CodexEffortLevel } from "../../engine/bridgeTypes";
import {
  codexModelOffersServiceTier,
  defaultCodexEffortLevel,
  defaultCodexModelSlug,
  getCodexModelInfo,
} from "../../shared/providers/codex/models";
import {
  catalogDefaultEffort,
  catalogDefaultSlug,
} from "../../shared/providers/codex/modelCatalog";
import { workspaceHash } from "../../engine/workspaceHash";
import { isCodexEffortLevel } from "./codexEffortLevels";
import {
  clearLegacyCodexPinFlags,
  readLegacyCodexEffortFlag,
  readLegacyCodexModelFlag,
} from "./codexLegacyPinFlags";
import { readRolloutEffectiveModel } from "../codexThread/rolloutModel";
import { findRolloutPath } from "../codexThread/rolloutFiles";
import {
  loadBridgeThreadRecord,
  loadBridgeThreadRecordIfExists,
  saveBridgeThreadRecord,
  type BridgeThreadRecord,
} from "../codexThread/threadRecord";

/**
 * The model and effort a bridge session runs, and how it comes by
 * them. WAT321 holds this because Codex does not: a thread resumed cold
 * reports the `config.toml` model, not the one it last ran. A session
 * is born on what Codex recommends at that moment, keeps what it was
 * last set to across restarts, and forgets on reset, which is the way
 * back to the current recommendation. `config.toml` is never read: it
 * is a machine-wide preference that would make the same install behave
 * differently on two machines.
 */

/** The effort that turns one prompt into open-ended work. Codex sleeps
 * between checks and is silent for as long as each sleep lasts, which
 * no stall window can tell from a hang, so the turn runner lifts its
 * timers for a turn at this level. */
export const PERSISTENT_EFFORT: CodexEffortLevel = "persistent";

/** What a session runs. A null field tells `turn/start` to inherit. */
export interface CodexSessionPin {
  model: string | null;
  effort: CodexEffortLevel | null;
}

/** The pin each thread's migration produced, kept for the life of the
 * window. `readSessionPin` runs on the status-bar tick and a migration
 * walks Codex's sessions folder, so a record whose write keeps failing
 * would otherwise walk it every second. Keyed by thread, since a
 * recovered or rotated session is another thread and migrates for
 * itself. */
const migrationCache = new Map<string, CodexSessionPin>();

/** What Codex would run for a new session right now, as the menus show
 * it: from the live catalog, else the cache file's guess. `pickedEffort`
 * is an effort the user chose with no model pinned, and it stands while
 * the recommended model offers it. */
function codexRecommendedPin(pickedEffort?: string | null): CodexSessionPin {
  return recommendedPin(defaultCodexModelSlug(), defaultCodexEffortLevel(), pickedEffort);
}

/** The recommendation a session is born, run, or migrated on: the live
 * catalog's alone, and both halves null without one, so Codex chooses.
 * Constraint: the cache file may describe another binary, and a session
 * keeps the model it was born on. */
export function codexLiveRecommendedPin(pickedEffort?: string | null): CodexSessionPin {
  return recommendedPin(catalogDefaultSlug(), catalogDefaultEffort(), pickedEffort);
}

function recommendedPin(
  model: string | null,
  defaultEffort: string | null,
  pickedEffort: string | null | undefined
): CodexSessionPin {
  if (
    model !== null &&
    typeof pickedEffort === "string" &&
    isCodexEffortLevel(pickedEffort) &&
    modelSupportsEffort(model, pickedEffort)
  ) {
    return { model, effort: pickedEffort };
  }
  return { model, effort: defaultEffort };
}

/** The effort a model defaults to, or null when the model is unknown.
 * A model switch with no effort named takes this, since the old model's
 * level may be one the new model does not have. */
export function defaultEffortForModel(slug: string | null): CodexEffortLevel | null {
  if (slug === null) return null;
  const info = getCodexModelInfo(slug);
  const cand = info?.defaultEffort;
  return typeof cand === "string" && cand.length > 0 ? cand : null;
}

/** Recover a pin for a session from before pins were stored, most
 * deliberate signal first: the retired workspace flag (the user's own
 * pick), then the model the session's rollout shows it running, then
 * the live recommendation, since the result is saved. The rollout step
 * is what keeps an existing session on its model across an upgrade. */
function migrateLegacyPin(record: BridgeThreadRecord): CodexSessionPin {
  const wsHash = workspaceHash(record.workspacePath);
  const recommended = codexLiveRecommendedPin();

  const fromRollout =
    record.threadId !== null
      ? (() => {
          const path = findRolloutPath(record.threadId);
          return path !== null ? readRolloutEffectiveModel(path) : null;
        })()
      : null;

  const model =
    readLegacyCodexModelFlag(wsHash) ?? fromRollout ?? recommended.model;

  // The recovered model's own default, never the recommended model's.
  const effort =
    readLegacyCodexEffortFlag(wsHash) ?? defaultEffortForModel(model);

  return { model, effort };
}

/** The pin for this workspace's session, as the menus show it. Never
 * throws. A record from before pins were stored is migrated in place on
 * its first read. A workspace with no record, or a reset one, shows
 * Codex's recommendation, which the next spawn uses once it is live. */
export function readSessionPin(workspacePath: string): CodexSessionPin {
  return readPinWith(workspacePath, codexRecommendedPin);
}

/** The pin a turn runs. It differs from the shown one only with no
 * model pinned, where it takes the live recommendation alone. */
export function readDispatchPin(workspacePath: string): CodexSessionPin {
  return readPinWith(workspacePath, codexLiveRecommendedPin);
}

function readPinWith(
  workspacePath: string,
  recommend: (pickedEffort?: string | null) => CodexSessionPin
): CodexSessionPin {
  const record = loadBridgeThreadRecordIfExists(workspacePath);
  if (record === null) return recommend();

  if (typeof record.model === "string" && record.model.length > 0) {
    const stored = record.effort;
    // A missing or unrecognized effort takes the pinned model's own
    // default, because a null effort on `turn/start` inherits
    // `config.toml`. That default is itself null when no source knows
    // the model. Null is then the honest answer: a guessed level the
    // model may not accept would turn a quiet inherit into a turn error.
    const effort =
      typeof stored === "string" && isCodexEffortLevel(stored)
        ? stored
        : defaultEffortForModel(record.model);
    return { model: record.model, effort };
  }

  // A resolved null was cleared on purpose, and a migration here would
  // restore the model the user just cleared.
  if (record.pinResolved === true) return recommend(record.effort);

  // With no thread there is nothing to recover a model from.
  if (record.threadId === null) return recommend(record.effort);

  let migrated = migrationCache.get(record.threadId);
  if (migrated === undefined) {
    migrated = migrateLegacyPin(record);
    migrationCache.set(record.threadId, migrated);
    const persisted = saveBridgeThreadRecord({
      ...record,
      model: migrated.model,
      effort: migrated.effort,
      pinResolved: true,
    });
    // The flags go only once the record is on disk. They are the one
    // other copy of the user's choice.
    if (persisted) clearLegacyCodexPinFlags(workspaceHash(record.workspacePath));
  }
  // A migration that found no model saved a resolved null, which reads
  // as the recommendation from then on.
  return migrated.model !== null ? migrated : recommend(migrated.effort);
}

/** True when the model advertises this effort level. False for a model
 * no source knows, so an unverifiable pairing falls back to the model's
 * default. */
function modelSupportsEffort(slug: string, effort: CodexEffortLevel): boolean {
  const info = getCodexModelInfo(slug);
  if (info === null) return false;
  return info.supportedEfforts.some((level) => level.effort === effort);
}

/** Pin a model onto this workspace's session. The effort and the speed
 * tier carry over when the new model offers them, and fall to its
 * defaults when it does not, since a pairing the model lacks is
 * rejected mid-turn. A pin written before any session exists is kept
 * and honored by the first spawn. */
export function writeSessionModel(workspacePath: string, slug: string): void {
  const record = loadBridgeThreadRecord(workspacePath);
  const current = record.effort;
  const keepCurrent =
    typeof current === "string" &&
    isCodexEffortLevel(current) &&
    modelSupportsEffort(slug, current);
  const tier = record.serviceTier ?? null;
  const keepTier = tier !== null && codexModelOffersServiceTier(slug, tier);
  saveBridgeThreadRecord({
    ...record,
    model: slug,
    effort: keepCurrent ? current : defaultEffortForModel(slug),
    serviceTier: keepTier ? tier : null,
    pinResolved: true,
  });
}

/** Pin an effort onto this workspace's session. Null clears it. With no
 * model pinned, the effort rides on Codex's recommended model for as
 * long as that model offers it. */
export function writeSessionEffort(
  workspacePath: string,
  level: CodexEffortLevel | null
): void {
  const record = loadBridgeThreadRecord(workspacePath);
  saveBridgeThreadRecord({ ...record, effort: level, pinResolved: true });
}

/** True when the pin is exactly what Codex recommends now. */
export function pinMatchesCodexDefault(pin: CodexSessionPin): boolean {
  const recommended = codexRecommendedPin();
  if (recommended.model === null) return false;
  return pin.model === recommended.model && pin.effort === recommended.effort;
}
