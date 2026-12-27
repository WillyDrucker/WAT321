import * as vscode from "vscode";
import type { BridgeStage } from "../../engine/bridgeTypes";
import { formatDuration } from "../../engine/durationFormat";
import { openWorkspaceId, openWorkspacePath } from "../../engine/openWorkspace";
import { SETTING } from "../../engine/settingsKeys";
import { readRunningHeartbeat } from "../../engine/turnHeartbeat";
import { pickedWaitMode } from "../../shared/bridge/bridgeFlags";
import { latestAlias, readAliases } from "../../shared/bridge/sessionAliases";
import { makeCancelItem, makePauseResumeItem } from "../../shared/ui/menuRows";
import { isBridgeBusy, isPaused } from "../bridgeWindowState";
import { loadBridgeThreadRecord } from "../codexThread/threadRecord";
import { nextWaitMode, WAIT_MODE_LABELS } from "../codexTurn/waitMode";
import { listOfferedLateReplies } from "./lateReplyPickers";
import { createMenuDispatch } from "./menuActionDispatch";
import { EPIC_HANDSHAKE_MENU_TEXT, makeInFlightLockedItem, type Item } from "./menuActions";

/** The bridge's main menu, which a click on its status bar item opens. `menuActionDispatch.ts` runs the picks. */

const STAGE_LABELS: Record<BridgeStage, string> = {
  dispatched: "1/5 dispatched",
  received: "2/5 received",
  working: "3/5 working",
  writing: "4/5 writing",
  complete: "5/5 complete",
};

/** From here on the menu says that a turn looks stuck. It's long before the turn's own limit, so a cancel
 * still saves time. */
const LONG_WRITING_MS = 3 * 60_000;
const LONG_SILENCE_MS = 60_000;

/** What the running Codex turn is doing. Null when none has a heartbeat. */
function makeInFlightStatusItem(): Item | null {
  const beat = readRunningHeartbeat(openWorkspaceId(), "codex");
  if (!beat) return null;

  const now = Date.now();
  const lastActivityAt = beat.lastActivityAt ?? beat.lastProgressAt;
  const inStageMs = now - (beat.stageEnteredAt?.[beat.stage] ?? lastActivityAt);
  const silentMs = now - lastActivityAt;
  const isSilent = silentMs > LONG_SILENCE_MS;
  const isStuck = isSilent && beat.stage === "writing" && inStageMs > LONG_WRITING_MS;

  const parts = [`${STAGE_LABELS[beat.stage]} for ${formatDuration(inStageMs)}`, `last update ${formatDuration(silentMs)} ago`];
  if (beat.activeTool) parts.push(`tool: ${beat.activeTool}`);
  if (isStuck) parts.push("looks stuck on flush - consider CANCEL");
  else if (isSilent) parts.push("no recent activity - watching");

  return {
    label: "BRIDGE STATUS",
    description: isStuck
      ? "Stage 4/5 has not advanced - reply may be stuck on flush"
      : "Live snapshot of the in-flight Codex turn",
    detail: parts.join(" | "),
    iconPath: new vscode.ThemeIcon("wat321-square-info"),
    action: "in-flight-info",
  };
}

/** Locked during a turn, which has settled on its way of waiting already. */
function makeWaitModeItem(inFlight: boolean): Item {
  const picked = pickedWaitMode(openWorkspaceId());
  // The menu only switches between two, and a plain wait shows as the one it would switch to.
  const current = picked === "standard" ? "adaptive" : picked;
  const label = `WAIT MODE: ${WAIT_MODE_LABELS[current]}`;
  if (inFlight) return makeInFlightLockedItem(label);
  return {
    label,
    description: `Click to switch to ${WAIT_MODE_LABELS[nextWaitMode(current)]}.`,
    iconPath: new vscode.ThemeIcon("wat321-square-bolt"),
    action: "wait-mode-toggle",
  };
}

/** The rows for OpenCode and the local model, each only when a prompt could go there. */
function makeOpenCodeItems(): Item[] {
  const config = vscode.workspace.getConfiguration("wat321");
  if (!config.get<boolean>(SETTING.enableOpenCode, false)) return [];
  const aliases = readAliases(openWorkspaceId());
  const row = (name: string, what: string, newest: string | null, action: Item["action"]): Item => ({
    label: `MANAGE ${name}${newest ? ` (${newest})` : ""}`,
    description: `List, resume, or manage ${what} sessions.`,
    iconPath: new vscode.ThemeIcon("wat321-square-info"),
    action,
  });
  const items = [row("OPENCODE", "OpenCode", latestAlias(aliases.opencode), "manage-opencode-sessions")];
  if (config.get<string>(SETTING.localEndpoint, "").trim() !== "") {
    items.push(row("LOCAL LLM", "local LLM", latestAlias(aliases.local), "manage-local-llm-sessions"));
  }
  return items;
}

export async function showMainMenu(): Promise<void> {
  const paused = isPaused();
  const ws = openWorkspacePath();
  const inFlight = isBridgeBusy(ws);
  const lateReplies = listOfferedLateReplies(ws);
  const record = ws !== null ? loadBridgeThreadRecord(ws) : null;
  // Without a session the counter is only the next free number, so no row shows it.
  const session = record !== null && record.threadId !== null ? ` (S${record.sessionCounter})` : "";

  const items: Item[] = [];
  const status = inFlight ? makeInFlightStatusItem() : null;
  if (status) items.push(status);
  items.push(
    {
      label: `RETRIEVE LATE REPLIES (${lateReplies.length})`,
      description: lateReplies.length === 0 ? "No pending replies right now." : "Copies to clipboard and clears the inbox.",
      iconPath: new vscode.ThemeIcon("mail"),
      action: "retrieve",
    },
    {
      label: `MANAGE CODEX${session}`,
      description: "Switch, reset, delete, or change model settings.",
      iconPath: new vscode.ThemeIcon("wat321-square-info"),
      action: "manage-sessions",
    },
    ...makeOpenCodeItems()
  );
  if (!paused) items.push(makeWaitModeItem(inFlight));
  if (!paused && record !== null && record.consecutiveFailures > 0) {
    items.push({
      label: "CLEAR",
      description: "Clears bridge errors, only if there's something to clear.",
      detail: record.lastError ? `Last error: ${record.lastError.slice(0, 120)}` : undefined,
      iconPath: new vscode.ThemeIcon("wat321-square-check"),
      action: "clear-error",
    });
  }
  // The last three are always there: they're the way out when nothing else works.
  items.push(
    {
      label: "RESTART EPIC HANDSHAKE BRIDGE",
      description: `Cancel, clear and restart bridge.${session && ` Resumes${session} on next prompt.`}`,
      iconPath: new vscode.ThemeIcon("sync"),
      action: "restart-bridge",
    },
    makePauseResumeItem(paused, EPIC_HANDSHAKE_MENU_TEXT),
    makeCancelItem(EPIC_HANDSHAKE_MENU_TEXT)
  );

  const pick = await vscode.window.showQuickPick(items, {
    title: `WAT321 Epic Handshake${paused ? " (paused)" : ""}`,
    placeHolder: "Choose an action",
  });
  if (pick) await createMenuDispatch({ reopenMainMenu: showMainMenu })(pick.action, { ws, lateReplies, inFlight });
}
