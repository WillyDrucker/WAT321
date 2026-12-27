import * as vscode from "vscode";
import type { CodexServiceTier } from "../../shared/providers/codex/modelCatalog";
import { shorten, valueLabel } from "./codexSettingsLabels";
import { type PickResult, pickValue } from "./valuePicker";

/** Lets the user pick a speed for a model with more than one above standard. Each has Codex's own text, since
 * a faster one uses up more. Null is standard, here and in what comes back. */
export function pickSpeed(tiers: readonly CodexServiceTier[], current: string | null): Promise<PickResult<string | null>> {
  const row = (id: string | null, name: string, description: string) => ({
    value: id,
    label: valueLabel(name, shorten(description), { current: id === current, default: id === null }),
    iconPath: new vscode.ThemeIcon("zap"),
  });
  return pickValue(
    [row(null, "Standard", "Standard speed and usage"), ...tiers.map((tier) => row(tier.id, tier.name, tier.description))],
    { title: "Codex speed", placeHolder: "Pick a speed" }
  );
}
