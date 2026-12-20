import * as vscode from "vscode";
import type { CodexEffortLevel } from "../../engine/bridgeTypes";
import {
  getCodexModelInfo,
  listCodexEffortLevelsAcrossModels,
} from "../../shared/providers/codex/models";
import { shortenForRow } from "./codexDefaultsBaseline";
import { defaultEffortForModel, PERSISTENT_EFFORT } from "./codexSessionSettings";
import { EPIC_HANDSHAKE_MENU_TEXT, type PickResult } from "../statusBar/menuActions";
import { makeBackItem, makeCancelItem, makePauseResumeItem } from "../../shared/ui/menuRows";
import { isPaused, setPaused } from "../bridgeWindowState";

/**
 * The Codex effort picker, opened from the Codex Model Settings picker.
 * Rows are the selected model's own advertised levels, so a level a
 * model adds shows up with no code change and stays off models that
 * lack it. A model no source describes yet gets every level any known
 * model advertises, marked unverified, and with nothing known at all
 * the four levels every model has shared. Callers pass the session's
 * effective model: a null slug falls to that last list and hides the
 * higher levels.
 */

type RowKind = "back" | "value" | "pause" | "resume" | "cancel";

interface EffortRow extends vscode.QuickPickItem {
  rowKind: RowKind;
  effort?: CodexEffortLevel;
}

/** Under the persistent row, the one level whose turn Claude's call
 * cannot wait out. The row's own text is Codex's, this line is ours. */
const PERSISTENT_ROW_DETAIL =
  "Codex can work on one prompt for hours and uses more of your limit. The reply lands in the inbox when it finishes.";

const FALLBACK_QUARTET: { effort: CodexEffortLevel; description: string }[] = [
  { effort: "low", description: "Fast responses with lighter reasoning." },
  { effort: "medium", description: "Balanced speed and depth." },
  { effort: "high", description: "Greater reasoning depth." },
  { effort: "xhigh", description: "Extra-high reasoning depth." },
];

export async function pickEffort(
  current: CodexEffortLevel | null,
  modelSlug: string | null
): Promise<PickResult<CodexEffortLevel | null>> {
  const modelInfo = modelSlug !== null ? getCodexModelInfo(modelSlug) : null;
  const advertised =
    modelInfo !== null && modelInfo.supportedEfforts.length > 0
      ? modelInfo.supportedEfforts
      : null;
  const acrossModels = advertised === null ? listCodexEffortLevelsAcrossModels() : [];
  const unverified = advertised === null && acrossModels.length > 0;
  const supported: { effort: CodexEffortLevel; description: string }[] =
    advertised ?? (unverified ? acrossModels : FALLBACK_QUARTET);

  // Null for a model no source knows. No row is then tagged as the
  // default, where a guessed level would be wrong as often as right.
  const baseline = defaultEffortForModel(modelSlug);

  const pauseItem = makePauseResumeItem(isPaused(), EPIC_HANDSHAKE_MENU_TEXT);
  const cancelItem = makeCancelItem(EPIC_HANDSHAKE_MENU_TEXT);

  const items: EffortRow[] = [
    { ...makeBackItem(), rowKind: "back" },
    ...supported.map((e): EffortRow => {
      const isDefault = e.effort === baseline;
      const isCurrent =
        e.effort === current || (current === null && e.effort === baseline);
      const checkPrefix = isCurrent ? "✔️ " : "";
      const tagSuffix = isDefault ? " *default*" : "";
      const shortDescription = shortenForRow(e.description);
      const descSuffix = shortDescription ? ` - ${shortDescription}` : "";
      return {
        rowKind: "value",
        effort: e.effort,
        label: `${checkPrefix}${e.effort.toUpperCase()}${tagSuffix}${descSuffix}`,
        detail: e.effort === PERSISTENT_EFFORT ? PERSISTENT_ROW_DETAIL : undefined,
        iconPath: new vscode.ThemeIcon("dashboard"),
      };
    }),
    { ...pauseItem, rowKind: pauseItem.action === "resume" ? "resume" : "pause" },
    { ...cancelItem, rowKind: "cancel" },
  ];

  const modelName = modelInfo?.displayName ?? modelSlug;
  const pick = await vscode.window.showQuickPick<EffortRow>(items, {
    title:
      modelName === null
        ? "Codex effort"
        : `Effort for ${modelName}${unverified ? " (levels unverified for this model)" : ""}`,
    placeHolder: "Pick an effort level",
  });
  if (!pick || pick.rowKind === "back") return { kind: "cancelled" };
  if (pick.rowKind === "value" && pick.effort !== undefined) {
    return { kind: "picked", value: pick.effort };
  }
  if (pick.rowKind === "pause") {
    setPaused(true);
    return { kind: "cancelled" };
  }
  if (pick.rowKind === "resume") {
    setPaused(false);
    return { kind: "cancelled" };
  }
  return pick.rowKind === "cancel" ? { kind: "cancel-turn" } : { kind: "cancelled" };
}
