import * as vscode from "vscode";
import type { CodexEffortLevel } from "../../engine/bridgeTypes";
import { getCodexModelInfo, listCodexEffortLevels } from "../../shared/providers/codex/models";
import { PERSISTENT_EFFORT } from "./codexSessionPin";
import { shorten, valueLabel } from "./codexSettingsLabels";
import { type PickResult, pickValue } from "./valuePicker";

/** The levels of the last resort, which every model has had so far. */
const COMMON_LEVELS: readonly { effort: CodexEffortLevel; description: string }[] = [
  { effort: "low", description: "Fast responses with lighter reasoning." },
  { effort: "medium", description: "Balanced speed and depth." },
  { effort: "high", description: "Greater reasoning depth." },
  { effort: "xhigh", description: "Extra-high reasoning depth." },
];

/** Claude can't wait that long for an answer, and Codex's own text doesn't say so. */
const PERSISTENT_DETAIL =
  "Codex can work on one prompt for hours and uses more of your limit. The reply lands in the inbox when it finishes.";

/** Lets the user pick an effort out of those the model itself names. For a model nobody knows yet it's what
 * any other one names, and the title says so. */
export function pickEffort(current: CodexEffortLevel | null, model: string | null): Promise<PickResult<CodexEffortLevel>> {
  const info = model === null ? null : getCodexModelInfo(model);
  const own = info?.supportedEfforts ?? [];
  const others = own.length > 0 ? [] : listCodexEffortLevels();
  const levels = [own, others].find((list) => list.length > 0) ?? COMMON_LEVELS;
  const usual = info?.defaultEffort ?? null;
  const name = info?.displayName ?? model;
  return pickValue(
    levels.map(({ effort, description }) => ({
      value: effort,
      label: valueLabel(effort, shorten(description), { current: effort === (current ?? usual), default: effort === usual }),
      detail: effort === PERSISTENT_EFFORT ? PERSISTENT_DETAIL : undefined,
      iconPath: new vscode.ThemeIcon("dashboard"),
    })),
    {
      title: name === null ? "Codex effort" : `Effort for ${name}${others.length > 0 ? " (levels unverified for this model)" : ""}`,
      placeHolder: "Pick an effort level",
    }
  );
}
