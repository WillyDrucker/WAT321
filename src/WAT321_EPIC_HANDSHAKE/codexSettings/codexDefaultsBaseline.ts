import type { CodexEffortLevel } from "../../engine/bridgeTypes";
import type { CodexModelInfo, CodexServiceTier } from "../../shared/providers/codex/modelCatalog";
import {
  codexServiceTiers,
  defaultCodexModelSlug,
  getCodexModelInfo,
  isUnlistedCodexModel,
} from "../../shared/providers/codex/models";
import { workspaceHash } from "../../engine/workspaceHash";
import {
  readCodexSandboxOverride,
  type CodexSandboxState,
} from "./codexSandboxOverride";
import {
  defaultEffortForModel,
  pinMatchesCodexDefault,
  readSessionPin,
} from "./codexSessionSettings";
import { readSessionServiceTier, STANDARD_SERVICE_TIER } from "./codexSessionSpeed";
import { currentWorkspacePath } from "../bridgeWindowState";

/**
 * Labels for the Codex Model Settings picker, and the baseline they
 * compare against. The baseline is what Codex recommends: the model
 * `model/list` marks as default, that model's own default effort,
 * standard speed, and a read-only sandbox. `*default*` marks a row
 * that matches it. Nothing here is a default of WAT321's.
 */

/** Stands in for the workspace path in a window with no folder open,
 * so the session record and the sandbox flag still share one key that
 * no real project uses. */
const NO_WORKSPACE = "no-workspace";

export function currentWorkspacePathOrSentinel(): string {
  return currentWorkspacePath() ?? NO_WORKSPACE;
}

export function currentWsHash(): string {
  return workspaceHash(currentWorkspacePathOrSentinel());
}

export function capitalizeFirst(s: string): string {
  if (s.length === 0) return s;
  return s.charAt(0).toUpperCase() + s.slice(1);
}

/** A description cut to its first sentence, and capped, so it fits a
 * narrow QuickPick row. */
export function shortenForRow(description: string): string {
  if (!description) return "";
  const trimmed = description.trim();
  const firstSentence = trimmed.split(/\.\s/)[0]?.replace(/\.$/, "") ?? trimmed;
  const candidate = firstSentence.length > 0 ? firstSentence : trimmed;
  return candidate.length <= 60 ? candidate : `${candidate.slice(0, 57)}...`;
}

export function modelRowLabel(model: string | null): string {
  const baseline = baselineModel();
  const effective = model ?? baseline;
  if (effective === null) {
    return "MODEL: (codex config has no model set)";
  }
  const info = getCodexModelInfo(effective);
  const label = (info?.displayName ?? effective).toUpperCase();
  const isDefault = effective === baseline;
  const warn = retirementNote(info) !== null ? "⚠ " : "";
  const unlisted = isUnlistedCodexModel(effective) ? " (unlisted)" : "";
  return `MODEL: ${warn}${label}${unlisted}${isDefault ? " *default*" : ""}`;
}

/** The model row's description, led by the retirement notice when the
 * model has one. */
export function modelRowDescription(model: string | null): string {
  const effective = model ?? baselineModel();
  const note =
    effective === null ? null : retirementNote(getCodexModelInfo(effective));
  return note === null ? "Click to change model." : `${note}. Click to change model.`;
}

/** The notice for a model OpenAI is retiring, naming the successor
 * Codex points to, else null. It reads "Retired" once the published
 * date has passed, though Codex may go on listing the model. */
export function retirementNote(info: CodexModelInfo | null): string | null {
  const upgrade = info?.upgrade ?? null;
  if (upgrade === null) return null;
  const past =
    upgrade.retirementAtMs !== null && upgrade.retirementAtMs <= Date.now();
  const successor =
    getCodexModelInfo(upgrade.model)?.displayName ?? upgrade.model;
  return `${past ? "Retired" : "Retiring"}, Codex recommends ${successor}`;
}

export function effortRowLabel(effort: CodexEffortLevel | null): string {
  const baseline = baselineEffort();
  const effective = effort ?? baseline;
  if (effective === null) {
    return "EFFORT: (no default available)";
  }
  const isDefault = effective === baseline;
  return `EFFORT: ${effective.toUpperCase()}${isDefault ? " *default*" : ""}`;
}

/** The tiers beyond standard the session's model offers, and the one
 * the session runs, null for standard. */
interface SpeedState {
  tiers: readonly CodexServiceTier[];
  active: CodexServiceTier | null;
}

/** Null when the model offers nothing beyond standard. The speed row
 * is then left out. */
export function sessionSpeedState(): SpeedState | null {
  const workspacePath = currentWorkspacePathOrSentinel();
  const tiers = codexServiceTiers(readSessionPin(workspacePath).model ?? baselineModel());
  if (tiers.length === 0) return null;
  const running = readSessionServiceTier(workspacePath);
  return { tiers, active: tiers.find((t) => t.id === running) ?? null };
}

/** Standard is Codex's own default on every model, so it carries the
 * tag. */
export function speedRowLabel(state: SpeedState): string {
  return state.active !== null
    ? `SPEED: ${state.active.name.toUpperCase()}`
    : "SPEED: STANDARD *default*";
}

/** One tier toggles in place, several open the speed picker. */
export function speedRowDescription(state: SpeedState): string {
  if (state.tiers.length > 1) return "Click to change speed.";
  if (state.active !== null) return "Click to switch to STANDARD.";
  const only = state.tiers[0];
  const detail = only.description.length > 0 ? `: ${only.description}` : "";
  return `Click to switch to ${only.name.toUpperCase()}${detail}.`;
}

export function sandboxIsDefault(state: CodexSandboxState): boolean {
  return state === "read-only";
}

/** The model Codex recommends for a new session, read live from the
 * catalog. Null when no catalog has answered, and the picker then has
 * nothing to mark as default. `config.toml` is never read: it is a
 * machine-wide preference Codex's own TUI writes, and it would give the
 * same install a different default on two machines. */
export function baselineModel(): string | null {
  return defaultCodexModelSlug();
}

/** The default effort of the session's own model, not of the model
 * Codex recommends, so the tag in the effort picker marks the default
 * of the model actually selected. Null when nothing can answer. */
export function baselineEffort(): CodexEffortLevel | null {
  const model = readSessionPin(currentWorkspacePathOrSentinel()).model;
  return defaultEffortForModel(model ?? baselineModel());
}

export function everythingAtDefault(): boolean {
  const sandbox = readCodexSandboxOverride(currentWsHash());
  if (!sandboxIsDefault(sandbox)) return false;
  if (readSessionServiceTier(currentWorkspacePathOrSentinel()) !== STANDARD_SERVICE_TIER) {
    return false;
  }
  return pinMatchesCodexDefault(readSessionPin(currentWorkspacePathOrSentinel()));
}
