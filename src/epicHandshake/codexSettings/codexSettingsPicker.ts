import * as vscode from "vscode";
import { workspaceHash } from "../../engine/workspaceHash";
import { makeBackItem, makeCancelItem, makePauseResumeItem } from "../../shared/ui/menuRows";
import { isPaused, setPaused } from "../bridgeWindowState";
import { epicHandshakeLogger } from "../epicHandshakeLogger";
import { type ActionContext, type DispatchAction, EPIC_HANDSHAKE_MENU_TEXT, warnNotSaved } from "../statusBar/menuActions";
import { ensureCodexCatalog } from "./codexCatalogRefresh";
import { pickEffort } from "./codexEffortPicker";
import { pickModel } from "./codexModelPicker";
import { writeCodexSandboxOverride } from "./codexSandboxOverride";
import { readSessionPin, writeSessionEffort, writeSessionModel, writeSessionServiceTier } from "./codexSessionPin";
import { effortRowLabel, modelRow, sandboxNow, sandboxRow, sessionSpeed, settingsFolder, speedRow } from "./codexSettingsLabels";
import { pickSpeed } from "./codexSpeedPicker";
import type { PickResult } from "./valuePicker";

/**
 * The Codex settings: model, effort, speed and sandbox, which go with every prompt. The sandbox is the
 * project's, and the others are the session's, so a new session starts on what Codex recommends.
 */

/** Where a click leads. After a change the menu opens again, so several can be made in one go. */
type Next = "again" | "closed" | "back" | "cancel-turn";
type Row = vscode.QuickPickItem & { run: () => Next | Promise<Next> };

export async function showCodexSettingsPicker(dispatch: DispatchAction, ctx: ActionContext): Promise<void> {
  // Mostly the answer is there. When it's old, Codex is started for it, which takes two seconds.
  await vscode.window.withProgress(
    { location: vscode.ProgressLocation.Window, title: "WAT321: reading Codex models" },
    () => ensureCodexCatalog(epicHandshakeLogger())
  );
  let next: Next = "again";
  while (next === "again") {
    const pick = await vscode.window.showQuickPick(settingsRows(), {
      title: "Codex Model Settings",
      placeHolder: "Pick a setting to change",
    });
    next = (await pick?.run()) ?? "closed";
  }
  if (next === "back") await dispatch("manage-sessions", ctx);
  if (next === "cancel-turn") await dispatch("cancel", ctx);
}

function settingsRows(): Row[] {
  const folder = settingsFolder();
  const { model, effort } = readSessionPin(folder);
  const speed = sessionSpeed();
  const pause = makePauseResumeItem(isPaused(), EPIC_HANDSHAKE_MENU_TEXT);
  return [
    { ...makeBackItem(), run: () => "back" },
    {
      ...modelRow(model),
      iconPath: new vscode.ThemeIcon("symbol-method"),
      run: async () => take(await pickModel(model), (slug) => writeSessionModel(folder, slug)),
    },
    {
      label: effortRowLabel(effort),
      description: "Click to change effort.",
      iconPath: new vscode.ThemeIcon("dashboard"),
      run: async () => take(await pickEffort(effort, model), (level) => writeSessionEffort(folder, level)),
    },
    ...(speed === null
      ? []
      : [
          {
            ...speedRow(speed),
            iconPath: new vscode.ThemeIcon("zap"),
            run: async (): Promise<Next> => {
              const { tiers, active } = speed;
              if (tiers.length > 1) return take(await pickSpeed(tiers, active?.id ?? null), (tier) => writeSessionServiceTier(folder, tier));
              return again(writeSessionServiceTier(folder, active !== null ? null : tiers[0].id));
            },
          },
        ]),
    {
      ...sandboxRow(),
      iconPath: new vscode.ThemeIcon("shield"),
      run: () => again(writeCodexSandboxOverride(workspaceHash(folder), sandboxNow() === "full-access" ? "read-only" : "full-access")),
    },
    {
      ...pause,
      run: () => {
        setPaused(pause.action === "pause");
        return pause.action === "pause" ? "closed" : "again";
      },
    },
    { ...makeCancelItem(EPIC_HANDSHAKE_MENU_TEXT), run: () => "cancel-turn" },
  ];
}

function take<TValue>(result: PickResult<TValue>, write: (value: TValue) => boolean): Next {
  if (result.kind === "cancel-turn") return "cancel-turn";
  return again(result.kind !== "picked" || write(result.value));
}

function again(isSaved: boolean): Next {
  if (!isSaved) warnNotSaved();
  return "again";
}
