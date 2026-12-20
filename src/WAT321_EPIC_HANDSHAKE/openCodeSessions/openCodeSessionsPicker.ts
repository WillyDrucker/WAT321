import * as vscode from "vscode";
import { formatSessionDisplayName } from "../../shared/bridge/bridgeConfig";
import {
  readAliases,
  updateAliases,
  type AliasMap,
  type SessionTarget,
} from "../../shared/bridge/sessionAliases";
import { readServeSessions } from "../../shared/providers/opencode/serveSessions";
import { EPIC_HANDSHAKE_MENU_TEXT } from "../statusBar/menuActions";
import { makeBackItem, makeCancelItem, makePauseResumeItem } from "../../shared/ui/menuRows";
import {
  buildCurrentRow,
  buildDeleteAllRow,
  buildDeleteRow,
  buildModelRow,
  buildResetRow,
  type PickerRow,
} from "./openCodeSessionsRows";
import { pickInstanceForTarget, TARGET_CONFIGS } from "./openCodeSessionsSource";
import { showSwitchSessionPicker } from "./openCodeSwitchSessionPicker";
import {
  managedServeOf,
  readOpenCodeRoutesConfigSnapshot,
} from "../../shared/bridge/openCodeRoutesConfigSnapshot";
import { isPaused, setPaused } from "../bridgeWindowState";

/**
 * The Manage Sessions sub-menu for the two targets the managed
 * `opencode serve` backs: `opencode` (cloud routes) and `local` (the
 * local LLM). They differ only in alias bucket and route kind, so one
 * picker serves both. The active alias is what a dispatch that names no
 * session resolves to, so the CURRENT row is what the next prompt uses.
 */

/** Save one confirmed change to the aliases and say so, or say that it
 * was not saved. The change goes onto the map as it is on disk now: the
 * menu read its copy before a dialog, and a dispatch can bind a session
 * meanwhile. */
function saveAliasChange(change: (map: AliasMap) => void, done: string): void {
  if (updateAliases(change)) {
    void vscode.window.showInformationMessage(done);
  } else {
    void vscode.window.showWarningMessage(
      "Epic Handshake: the session change could not be saved. Try again."
    );
  }
}

/** `back` and `cancel-turn` are the two rows the menu cannot run for
 * itself, handed to the caller. */
export async function showOpenCodeSessionsPicker(
  target: SessionTarget
): Promise<"back" | "cancel-turn" | undefined> {
  const cfg = TARGET_CONFIGS[target];
  const aliases = readAliases();
  const opencodeCfg = readOpenCodeRoutesConfigSnapshot();
  const serve = managedServeOf(opencodeCfg);

  const targetAliases = aliases[target];
  const sessionMetas = serve
    ? await readServeSessions(serve, Object.values(targetAliases).map((entry) => entry.sessionId))
    : [];
  const metaById = new Map(sessionMetas.map((s) => [s.id, s]));
  const instancesById = new Map(
    (opencodeCfg?.instances ?? []).map((i) => [i.id, i])
  );

  const activeAlias = aliases.activeAliases[target];
  const bucketSize = Object.keys(targetAliases).length;
  const toolDisplay = target === "local" ? "Local" : "OpenCode";
  const toolUpper = target === "local" ? "LOCAL LLM" : "OPENCODE";
  const ctx = { target, toolDisplay, toolUpper, activeAlias, bucketSize } as const;

  // The route's own name, except for local, where the model
  // llama-server has loaded is the truthful one when it gave a name.
  const activeInstance = pickInstanceForTarget(opencodeCfg, target);
  const modelLabelText =
    target === "local"
      ? activeInstance?.loadedModel || activeInstance?.alias || "Local LLM"
      : activeInstance?.alias ?? "(none)";

  const paused = isPaused();
  const pauseItem = makePauseResumeItem(paused, EPIC_HANDSHAKE_MENU_TEXT);

  const items: PickerRow[] = [
    { ...makeBackItem(), rowKind: "back" },
    buildModelRow(ctx, modelLabelText),
    buildCurrentRow(ctx),
    buildResetRow(ctx),
    buildDeleteRow(ctx),
    buildDeleteAllRow(ctx),
    {
      ...pauseItem,
      rowKind: pauseItem.action === "resume" ? "resume" : "pause",
    },
    { ...makeCancelItem(EPIC_HANDSHAKE_MENU_TEXT), rowKind: "cancel" },
  ];

  const pick = await vscode.window.showQuickPick<PickerRow>(items, {
    title: cfg.title,
    placeHolder: bucketSize === 0 ? cfg.emptyHint : "Choose an action",
  });
  if (!pick) return;
  if (pick.rowKind === "cancel") return "cancel-turn";
  if (pick.rowKind === "back") return "back";

  if (pick.rowKind === "pause") {
    setPaused(true);
    return;
  }
  if (pick.rowKind === "resume") {
    setPaused(false);
    return showOpenCodeSessionsPicker(target);
  }

  if (pick.rowKind === "model") {
    if (target === "local") {
      // The local route is its endpoint, so the row opens that
      // setting.
      await vscode.commands.executeCommand(
        "workbench.action.openSettings",
        "@id:wat321.localEndpoint"
      );
      return;
    }
    await vscode.commands.executeCommand(
      "wat321.modelBridge.pickActiveInstance",
      "remote"
    );
    return showOpenCodeSessionsPicker(target);
  }

  if (pick.rowKind === "current") {
    if (bucketSize === 0) {
      void vscode.window.showInformationMessage(
        `No ${toolDisplay} sessions yet. The next prompt to ${toolDisplay} creates one automatically.`
      );
      return showOpenCodeSessionsPicker(target);
    }
    const outcome = await showSwitchSessionPicker({
      target,
      toolDisplay,
      activeAlias,
      targetAliases,
      metaById,
      instancesById,
    });
    if (outcome.kind === "cancel-turn") return "cancel-turn";
    if (outcome.kind === "switched" && outcome.alias !== activeAlias) {
      const alias = outcome.alias;
      saveAliasChange(
        (map) => {
          map.activeAliases[target] = alias;
        },
        `Active ${toolDisplay} session: ${formatSessionDisplayName(target, alias)}.`
      );
    }
    if (outcome.kind === "close") return;
    return showOpenCodeSessionsPicker(target);
  }

  if (pick.rowKind === "reset") {
    if (activeAlias === null) {
      void vscode.window.showInformationMessage(
        `No active ${toolDisplay} session. The next prompt creates a fresh one.`
      );
      return showOpenCodeSessionsPicker(target);
    }
    const confirm = await vscode.window.showWarningMessage(
      `Reset ${toolDisplay} session? Next prompt starts fresh. The current alias (${activeAlias}) stays in the bucket and can be re-selected from CURRENT.`,
      "Reset",
      "Cancel"
    );
    if (confirm !== "Reset") return showOpenCodeSessionsPicker(target);
    saveAliasChange(
      (map) => {
        map.activeAliases[target] = null;
      },
      `${toolDisplay}: active session cleared. Next prompt creates a fresh session.`
    );
    return showOpenCodeSessionsPicker(target);
  }

  if (pick.rowKind === "delete") {
    if (activeAlias === null) {
      void vscode.window.showInformationMessage(
        `No active ${toolDisplay} session to delete. Use DELETE ALL to clear past sessions.`
      );
      return showOpenCodeSessionsPicker(target);
    }
    const display = formatSessionDisplayName(target, activeAlias);
    const confirm = await vscode.window.showWarningMessage(
      `Delete ${toolDisplay} session "${display}"? Removes the alias entry for ${activeAlias}. OpenCode keeps the underlying session for recovery.`,
      "Delete",
      "Cancel"
    );
    if (confirm !== "Delete") return showOpenCodeSessionsPicker(target);
    saveAliasChange(
      (map) => {
        delete map[target][activeAlias];
        // A dispatch may have made another session active meanwhile.
        if (map.activeAliases[target] === activeAlias) map.activeAliases[target] = null;
      },
      `Deleted ${toolDisplay} session ${activeAlias}.`
    );
    return showOpenCodeSessionsPicker(target);
  }

  if (pick.rowKind === "delete-all") {
    if (bucketSize === 0) {
      void vscode.window.showInformationMessage(
        `No ${toolDisplay} sessions to delete.`
      );
      return showOpenCodeSessionsPicker(target);
    }
    const confirm = await vscode.window.showWarningMessage(
      `Delete ALL ${bucketSize} ${toolDisplay} session${bucketSize === 1 ? "" : "s"}? Clears every alias. OpenCode keeps the underlying sessions for recovery.`,
      "Delete All",
      "Cancel"
    );
    if (confirm !== "Delete All") return showOpenCodeSessionsPicker(target);
    saveAliasChange(
      (map) => {
        map[target] = {};
        map.activeAliases[target] = null;
      },
      `${toolDisplay}: cleared ${bucketSize} session${bucketSize === 1 ? "" : "s"}.`
    );
    return showOpenCodeSessionsPicker(target);
  }
}
