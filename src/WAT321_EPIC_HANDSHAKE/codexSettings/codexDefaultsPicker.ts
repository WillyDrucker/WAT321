import * as vscode from "vscode";
import { getCodexModelInfo } from "../../shared/providers/codex/models";
import { ensureCodexCatalog } from "./codexCatalogRefresh";
import {
  baselineEffort,
  capitalizeFirst,
  currentWorkspacePathOrSentinel,
  currentWsHash,
  effortRowLabel,
  everythingAtDefault,
  modelRowDescription,
  modelRowLabel,
  retirementNote,
  sandboxIsDefault,
  sessionSpeedState,
  speedRowDescription,
  speedRowLabel,
} from "./codexDefaultsBaseline";
import { pickEffort } from "./codexEffortPicker";
import { pickModel } from "./codexModelPicker";
import {
  readCodexSandboxOverride,
  sandboxHasBeenTouched,
  writeCodexSandboxOverride,
} from "./codexSandboxOverride";
import {
  readSessionPin,
  writeSessionEffort,
  writeSessionModel,
} from "./codexSessionSettings";
import { writeSessionServiceTier } from "./codexSessionSpeed";
import { pickSpeed } from "./codexSpeedPicker";
import { EPIC_HANDSHAKE_MENU_TEXT, type ActionContext, type DispatchAction } from "../statusBar/menuActions";
import { makeBackItem, makeCancelItem, makePauseResumeItem } from "../../shared/ui/menuRows";
import { epicHandshakeLogger } from "../epicHandshakeLogger";
import { isPaused, setPaused } from "../bridgeWindowState";

/**
 * The Codex Model Settings picker: one place for the four values every
 * `turn/start` carries. Sandbox toggles in place, model and effort open
 * sub-pickers over what the running app-server advertises, and speed
 * shows only when the model offers a tier beyond standard. `*default*`
 * marks a row that matches Codex's own recommendation. Sandbox belongs
 * to the workspace, the other three to the session, so a fresh session
 * starts from Codex's recommendation again.
 */

type DefaultsRow = vscode.QuickPickItem & {
  rowKind: "model" | "effort" | "speed" | "sandbox" | "back" | "pause" | "resume" | "cancel";
};

/** The settings row's label in the sessions submenu. It says "Default"
 * only while every value matches Codex's recommendation. */
export function codexDefaultsHeadline(): string {
  return everythingAtDefault()
    ? "CODEX MODEL SETTINGS: Default"
    : "CODEX MODEL SETTINGS";
}

/** The row's sub-line: the current sandbox, model, and effort, and the
 * speed when it is not standard. */
export function codexDefaultsSubline(): string {
  const sandbox = readCodexSandboxOverride(currentWsHash());
  const pin = readSessionPin(currentWorkspacePathOrSentinel());
  const sandboxLabel = sandbox === "full-access" ? "Full-Access" : "Read-Only";
  const modelInfo = pin.model === null ? null : getCodexModelInfo(pin.model);
  const modelLabel =
    pin.model === null ? "default" : (modelInfo?.displayName ?? pin.model);
  const modelMark = retirementNote(modelInfo) !== null ? "⚠ " : "";
  const effort = pin.effort ?? baselineEffort();
  const effortLabel = effort === null ? "Default" : capitalizeFirst(effort);
  const speed = sessionSpeedState();
  const speedSegment = speed?.active ? ` · ${speed.active.name}` : "";
  return `${sandboxLabel} · ${modelMark}${modelLabel} · ${effortLabel}${speedSegment}`;
}

export async function showCodexDefaultsPicker(
  dispatch: DispatchAction,
  ctx: ActionContext
): Promise<void> {
  // Codex is asked what it can run before any row is drawn. Usually
  // free, but a first run or an old answer spawns a short-lived
  // app-server, which is why the wait is announced. A failure leaves
  // the rows on the last answer.
  await vscode.window.withProgress(
    {
      location: vscode.ProgressLocation.Window,
      title: "WAT321: reading Codex models",
    },
    () => ensureCodexCatalog(epicHandshakeLogger())
  );

  // Looped so each change returns here and the user can adjust several
  // values in one visit.
  const wsHash = currentWsHash();
  const workspacePath = currentWorkspacePathOrSentinel();
  while (true) {
    const { model, effort } = readSessionPin(workspacePath);
    const sandbox = readCodexSandboxOverride(wsHash);
    const speed = sessionSpeedState();

    const paused = isPaused();
    const pauseItem = makePauseResumeItem(paused, EPIC_HANDSHAKE_MENU_TEXT);
    const cancelItem = makeCancelItem(EPIC_HANDSHAKE_MENU_TEXT);

    const sandboxLabel = sandbox === "full-access" ? "FULL-ACCESS" : "READ-ONLY";
    const sandboxNext = sandbox === "full-access" ? "READ-ONLY" : "FULL-ACCESS";
    // The tag means the user has never picked a sandbox here. A
    // read-only they chose is a choice, not a default.
    const sandboxDefaultTag =
      sandboxIsDefault(sandbox) && !sandboxHasBeenTouched(wsHash)
        ? " *default*"
        : "";

    const items: DefaultsRow[] = [
      { ...makeBackItem(), rowKind: "back" },
      {
        label: modelRowLabel(model),
        description: modelRowDescription(model),
        iconPath: new vscode.ThemeIcon("symbol-method"),
        rowKind: "model",
      },
      {
        label: effortRowLabel(effort),
        description: "Click to change effort.",
        iconPath: new vscode.ThemeIcon("dashboard"),
        rowKind: "effort",
      },
      ...(speed !== null
        ? [
            {
              label: speedRowLabel(speed),
              description: speedRowDescription(speed),
              iconPath: new vscode.ThemeIcon("zap"),
              rowKind: "speed" as const,
            },
          ]
        : []),
      {
        label: `SANDBOX PERMISSION: ${sandboxLabel}${sandboxDefaultTag}`,
        description: `Click to switch to ${sandboxNext}.`,
        iconPath: new vscode.ThemeIcon("shield"),
        rowKind: "sandbox",
      },
      {
        ...pauseItem,
        rowKind: pauseItem.action === "resume" ? "resume" : "pause",
      },
      { ...cancelItem, rowKind: "cancel" },
    ];

    const pick = await vscode.window.showQuickPick<DefaultsRow>(items, {
      title: "Codex Model Settings",
      placeHolder: "Pick a setting to change",
    });
    if (!pick) return;
    if (pick.rowKind === "back") {
      await dispatch("manage-sessions", ctx);
      return;
    }

    if (pick.rowKind === "model") {
      const result = await pickModel(model);
      if (result.kind === "cancel-turn") break;
      if (result.kind === "picked" && result.value !== null) {
        writeSessionModel(workspacePath, result.value);
      }
      continue;
    }
    if (pick.rowKind === "effort") {
      const result = await pickEffort(effort, model);
      if (result.kind === "cancel-turn") break;
      if (result.kind === "picked") writeSessionEffort(workspacePath, result.value);
      continue;
    }
    if (pick.rowKind === "speed" && speed !== null) {
      if (speed.tiers.length === 1) {
        writeSessionServiceTier(workspacePath, speed.active !== null ? null : speed.tiers[0].id);
        continue;
      }
      const result = await pickSpeed(speed.tiers, speed.active?.id ?? null);
      if (result.kind === "cancel-turn") break;
      if (result.kind === "picked") writeSessionServiceTier(workspacePath, result.value);
      continue;
    }
    if (pick.rowKind === "sandbox") {
      writeCodexSandboxOverride(
        wsHash,
        sandbox === "full-access" ? "read-only" : "full-access"
      );
      continue;
    }
    if (pick.rowKind === "pause") {
      setPaused(true);
      return;
    }
    if (pick.rowKind === "resume") {
      setPaused(false);
      continue;
    }
    if (pick.rowKind === "cancel") break;
  }
  // Every cancel row, here or in a sub-picker, runs the one cancel
  // action, so it answers the same way in every menu.
  await dispatch("cancel", ctx);
}
