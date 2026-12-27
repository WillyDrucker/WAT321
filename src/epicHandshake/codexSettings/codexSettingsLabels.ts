import type { CodexEffortLevel } from "../../engine/bridgeTypes";
import { openWorkspacePath } from "../../engine/openWorkspace";
import { workspaceHash } from "../../engine/workspaceHash";
import type { CodexModelInfo, CodexServiceTier } from "../../shared/providers/codex/modelCatalog";
import { getCodexModelInfo, isUnlistedCodexModel, recommendedCodexModel } from "../../shared/providers/codex/models";
import { type CodexSandboxState, readCodexSandboxOverride, sandboxHasBeenTouched } from "./codexSandboxOverride";
import { isRecommendedPin, readSessionPin } from "./codexSessionPin";

/**
 * What the rows of the Codex settings say. `*default*` marks what Codex itself recommends: its model, that
 * model's effort, standard speed and a sandbox that only reads. None of it is a default of ours.
 */

const SHORT = 60;

/** Where the picks are kept. Without a folder that's a name no project has, so the menu works there too. */
export function settingsFolder(): string {
  return openWorkspacePath() ?? "no-workspace";
}

export function sandboxNow(): CodexSandboxState {
  return readCodexSandboxOverride(workspaceHash(settingsFolder()));
}

/** A row in a list of values to pick from. The tick is for the one in use. */
export function valueLabel(name: string, text: string, is: { current: boolean; default: boolean }): string {
  return `${is.current ? "✔️ " : ""}${name.toUpperCase()}${is.default ? " *default*" : ""}${text ? ` - ${text}` : ""}`;
}

/** The first sentence, cut to what fits in a row. */
export function shorten(description: string): string {
  const text = description.trim();
  const sentence = text.split(/\.\s/)[0].replace(/\.$/, "") || text;
  return sentence.length <= SHORT ? sentence : `${sentence.slice(0, SHORT - 3)}...`;
}

/** What Codex would take for a new session. Null when nobody knows yet, and then no row has the mark. */
export function recommendedModel(): string | null {
  return recommendedCodexModel()?.slug ?? null;
}

/** The effort the session's own model comes with, which may not be the one Codex recommends. */
function defaultEffort(): CodexEffortLevel | null {
  const { model } = readSessionPin(settingsFolder());
  return model === null ? null : (getCodexModelInfo(model)?.defaultEffort ?? null);
}

/** For a model that OpenAI takes out of service. Codex can go on listing it after its last day. */
export function retirementNote(info: CodexModelInfo | null): string | null {
  const upgrade = info?.upgrade ?? null;
  if (upgrade === null) return null;
  const isOver = upgrade.retirementAtMs !== null && upgrade.retirementAtMs <= Date.now();
  const successor = getCodexModelInfo(upgrade.model)?.displayName ?? upgrade.model;
  return `${isOver ? "Retired" : "Retiring"}, Codex recommends ${successor}`;
}

export function modelRow(picked: string | null): { label: string; description: string } {
  const recommended = recommendedModel();
  const slug = picked ?? recommended;
  if (slug === null) return { label: "MODEL: (codex config has no model set)", description: "Click to change model." };
  const info = getCodexModelInfo(slug);
  const note = retirementNote(info);
  const name = `${note === null ? "" : "⚠ "}${(info?.displayName ?? slug).toUpperCase()}`;
  const marks = `${isUnlistedCodexModel(slug) ? " (unlisted)" : ""}${slug === recommended ? " *default*" : ""}`;
  return { label: `MODEL: ${name}${marks}`, description: `${note === null ? "" : `${note}. `}Click to change model.` };
}

export function effortRowLabel(picked: CodexEffortLevel | null): string {
  const usual = defaultEffort();
  const effort = picked ?? usual;
  if (effort === null) return "EFFORT: (no default available)";
  return `EFFORT: ${effort.toUpperCase()}${effort === usual ? " *default*" : ""}`;
}

/** The speeds above standard that a model offers, and the one in use, null for standard. */
interface SpeedState {
  tiers: readonly CodexServiceTier[];
  active: CodexServiceTier | null;
}

/** Null when the session's model only has standard, and then there's no row for it. */
export function sessionSpeed(): SpeedState | null {
  const { model, serviceTier } = readSessionPin(settingsFolder());
  const tiers = model === null ? [] : (getCodexModelInfo(model)?.serviceTiers ?? []);
  return tiers.length === 0 ? null : { tiers, active: tiers.find((tier) => tier.id === serviceTier) ?? null };
}

/** A click opens the list when there are several, and else switches between the two. */
export function speedRow({ tiers, active }: SpeedState): { label: string; description: string } {
  const label = active !== null ? `SPEED: ${active.name.toUpperCase()}` : "SPEED: STANDARD *default*";
  if (tiers.length > 1) return { label, description: "Click to change speed." };
  if (active !== null) return { label, description: "Click to switch to STANDARD." };
  const [{ name, description }] = tiers;
  return { label, description: `Click to switch to ${name.toUpperCase()}${description ? `: ${description}` : ""}.` };
}

/** Marked as the default only until the user picks one. A sandbox somebody chose is a choice. */
export function sandboxRow(): { label: string; description: string } {
  const isFull = sandboxNow() === "full-access";
  const isUntouched = !isFull && !sandboxHasBeenTouched(workspaceHash(settingsFolder()));
  return {
    label: `SANDBOX PERMISSION: ${isFull ? "FULL-ACCESS" : "READ-ONLY"}${isUntouched ? " *default*" : ""}`,
    description: `Click to switch to ${isFull ? "READ-ONLY" : "FULL-ACCESS"}.`,
  };
}

/** The row in the menu above, which leads to these. */
export function codexSettingsRow(): { label: string; description: string } {
  const pin = readSessionPin(settingsFolder());
  const sandbox = sandboxNow();
  const isDefault = sandbox === "read-only" && isRecommendedPin(pin);
  const info = pin.model === null ? null : getCodexModelInfo(pin.model);
  const effort = pin.effort ?? defaultEffort() ?? "default";
  const speed = sessionSpeed()?.active;
  const parts = [
    sandbox === "full-access" ? "Full-Access" : "Read-Only",
    `${retirementNote(info) === null ? "" : "⚠ "}${info?.displayName ?? pin.model ?? "default"}`,
    effort.charAt(0).toUpperCase() + effort.slice(1),
    ...(speed ? [speed.name] : []),
  ];
  return { label: `CODEX MODEL SETTINGS${isDefault ? ": Default" : ""}`, description: parts.join(" · ") };
}
