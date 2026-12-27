import * as vscode from "vscode";
import { type CodexModelInfo, getCodexCatalog } from "../../shared/providers/codex/modelCatalog";
import {
  listKnownCodexSlugs,
  listSelectableCodexModels,
  listUnlistedCodexModels,
  recommendedCodexModel,
} from "../../shared/providers/codex/models";
import { rememberUnlistedPin } from "../../shared/providers/codex/unlistedModelPins";
import { makeSeparator } from "../../shared/ui/menuRows";
import { epicHandshakeLogger } from "../epicHandshakeLogger";
import { ensureCodexCatalog } from "./codexCatalogRefresh";
import { recommendedModel, retirementNote, shorten, valueLabel } from "./codexSettingsLabels";
import { type PickResult, pickValue, type ValueRow } from "./valuePicker";

const PIN = Symbol("pin");
const REFRESH = Symbol("refresh");

/**
 * Lets the user pick a model: those Codex lists, and under a heading of their own the ones it hides and the
 * ones the user typed in. The last two rows are for the day a new model comes, when Codex may not list it yet.
 */
export async function pickModel(current: string | null): Promise<PickResult<string>> {
  for (;;) {
    const recommended = recommendedModel();
    const listed = listSelectableCodexModels();
    const unlisted = listUnlistedCodexModels();
    const rowOf = (model: CodexModelInfo) => modelRow(model, model.slug === (current ?? recommended), model.slug === recommended);
    const rows: ValueRow<string | typeof PIN | typeof REFRESH>[] = [
      ...listed.map(rowOf),
      ...(unlisted.length > 0 ? [makeSeparator("Unlisted by Codex"), ...unlisted.map(rowOf)] : []),
      {
        value: PIN,
        label: "⌨️ PIN A MODEL BY SLUG",
        description: "Type a slug Codex has not listed yet.",
        iconPath: new vscode.ThemeIcon("edit"),
      },
      {
        value: REFRESH,
        label: "🔄 REFRESH MODELS",
        description: "Ask Codex again. New models appear as OpenAI enables them for your account.",
        iconPath: new vscode.ThemeIcon("refresh"),
      },
    ];
    const result = await pickValue(rows, {
      title: "Codex model",
      placeHolder:
        listed.length + unlisted.length > 0
          ? "Pick a model"
          : "Codex has not listed any model yet. Refresh, or pin a slug by hand.",
    });
    if (result.kind !== "picked") return result;
    if (typeof result.value === "string") return { kind: "picked", value: result.value };
    // These two come back to the list, which may have changed.
    if (result.value === REFRESH) await refreshModels();
    else {
      const slug = await askForSlug();
      if (slug !== null) return { kind: "picked", value: slug };
    }
  }
}

function modelRow(model: CodexModelInfo, isCurrent: boolean, isRecommended: boolean): ValueRow<string> {
  const note = retirementNote(model);
  return {
    value: model.slug,
    label: valueLabel(`${note === null ? "" : "⚠ "}${model.displayName}`, note ?? shorten(model.description), {
      current: isCurrent,
      default: isRecommended,
    }),
    iconPath: new vscode.ThemeIcon("symbol-method"),
  };
}

/** Only a model Codex doesn't know needs another yes. The next prompt shows whether it runs. */
async function askForSlug(): Promise<string | null> {
  const typed = await vscode.window.showInputBox({
    title: "Pin a Codex model by slug",
    prompt:
      "Type the slug exactly as Codex names it, lowercase and hyphenated. For a model OpenAI has enabled for your account that Codex keeps out of its picker.",
    placeHolder: "model slug",
    validateInput: whyNoSlug,
  });
  if (typed === undefined) return null;
  const slug = typed.trim();
  if (listKnownCodexSlugs().includes(slug)) return slug;
  const answer = await vscode.window.showWarningMessage(
    `Codex does not list "${slug}" for this account yet. Pin it anyway? The next prompt to Codex shows whether your account can run it, and the pin drops on its own once Codex lists the model.`,
    "Pin it",
    "Cancel"
  );
  if (answer !== "Pin it") return null;
  rememberUnlistedPin(slug);
  return slug;
}

/** What's wrong with a typed model, or null. */
export function whyNoSlug(typed: string): string | null {
  if (typed.trim() === "") return "Slug cannot be empty";
  return /\s/.test(typed.trim()) ? "Slug cannot contain whitespace" : null;
}

/** Says what came back, since whoever asks again looks for a model that isn't there. */
async function refreshModels(): Promise<void> {
  const before = getCodexCatalog();
  await vscode.window.withProgress(
    { location: vscode.ProgressLocation.Window, title: "WAT321: reading Codex models" },
    () => ensureCodexCatalog(epicHandshakeLogger(), { force: true })
  );
  const listed = listSelectableCodexModels().length;
  if (listed === 0 || getCodexCatalog() === before) {
    void vscode.window.showWarningMessage(
      "Epic Handshake: Codex could not be reached, so the model list could not be refreshed. Showing the last known list."
    );
    return;
  }
  const unlisted = listUnlistedCodexModels().length;
  const recommended = recommendedCodexModel();
  void vscode.window.showInformationMessage(
    `Epic Handshake: Codex lists ${listed} model${listed === 1 ? "" : "s"}${unlisted > 0 ? ` plus ${unlisted} unlisted` : ""}${recommended === null ? "" : `, default ${recommended.displayName}`}.`
  );
}
