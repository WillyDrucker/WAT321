import * as vscode from "vscode";
import type { BridgeStage } from "../../engine/bridgeTypes";
import { formatDuration } from "../../engine/durationFormat";
import { readRunningHeartbeat } from "../../engine/heartbeat/heartbeatReader";
import { SETTING } from "../../engine/settingsKeys";
import { workspaceHash } from "../../engine/workspaceHash";
import { latestAlias, readAliases } from "../../shared/bridge/sessionAliases";
import { makeCancelItem, makePauseResumeItem } from "../../shared/ui/menuRows";
import { currentWorkspacePath, isBridgeBusy, isPaused } from "../bridgeWindowState";
import { loadBridgeThreadRecord } from "../codexThread/threadRecord";
import {
  currentWaitMode,
  nextWaitMode,
  waitModeLabel,
} from "../codexTurn/waitMode";
import { listOfferedLateReplies } from "./lateReplyPickers";
import { createMenuDispatch } from "./menuActionDispatch";
import { EPIC_HANDSHAKE_MENU_TEXT, makeInFlightLockedItem, type Item } from "./menuActions";

/**
 * The Epic Handshake main menu, opened from the status bar item. Every
 * row carries an action that `menuActionDispatch.ts` runs, and the
 * sub-pickers receive the same dispatch, so each action has one switch.
 */

const STAGE_LABELS: Record<BridgeStage, string> = {
  dispatched: "1/5 dispatched",
  received: "2/5 received",
  working: "3/5 working",
  writing: "4/5 writing",
  complete: "5/5 complete",
};

/** When the status row hints that a turn is stuck. Both are far below
 * the wait's own ceiling, so the hint arrives while cancelling still
 * saves time. history: #61, #67. */
const STAGE_AGE_WARN_MS = 3 * 60_000;
const ACTIVITY_GAP_WARN_MS = 60_000;

/** The BRIDGE STATUS row for a running turn: its stage, the time in
 * that stage, the time since Codex last showed activity, and the active
 * tool. Null when no Codex turn on the workspace is beating. */
function makeInFlightStatusItem(ws: string | null): Item | null {
  if (!ws) return null;
  const hb = readRunningHeartbeat(workspaceHash(ws), "codex");
  if (!hb) return null;

  const now = Date.now();
  const lastActivityAt = hb.lastActivityAt ?? hb.lastProgressAt;
  const stageAgeMs = now - (hb.stageEnteredAt?.[hb.stage] ?? lastActivityAt);
  const sinceActivityMs = now - lastActivityAt;

  const stuckInWriting =
    hb.stage === "writing" &&
    stageAgeMs > STAGE_AGE_WARN_MS &&
    sinceActivityMs > ACTIVITY_GAP_WARN_MS;
  const generallyStalled =
    !stuckInWriting && sinceActivityMs > ACTIVITY_GAP_WARN_MS;

  const lines: string[] = [
    `${STAGE_LABELS[hb.stage]} for ${formatDuration(stageAgeMs)}`,
    `last update ${formatDuration(sinceActivityMs)} ago`,
  ];
  if (hb.activeTool) lines.push(`tool: ${hb.activeTool}`);
  if (stuckInWriting) lines.push("looks stuck on flush - consider CANCEL");
  else if (generallyStalled) lines.push("no recent activity - watching");

  return {
    label: "BRIDGE STATUS",
    description: stuckInWriting
      ? "Stage 4/5 has not advanced - reply may be stuck on flush"
      : "Live snapshot of the in-flight Codex turn",
    detail: lines.join(" | "),
    iconPath: new vscode.ThemeIcon("wat321-square-info"),
    action: "in-flight-info",
  };
}

export async function showMainMenu(): Promise<void> {
  const paused = isPaused();
  const ws = currentWorkspacePath();
  // Read on every open, so a menu reached through BACK shows the
  // present and not the moment its sub-menu opened.
  const inFlight = isBridgeBusy(ws);
  const lateReplies = listOfferedLateReplies(ws);
  const lateCount = lateReplies.length;
  const currentRecord = ws ? loadBridgeThreadRecord(ws) : null;
  const hasError = (currentRecord?.consecutiveFailures ?? 0) > 0;
  const sessionCounter = currentRecord?.sessionCounter ?? 1;
  // With no live session the stored counter is only the next one to be
  // used, so no row presents it as a session that exists.
  const hasActiveCodexSession =
    currentRecord?.threadId !== null && currentRecord?.threadId !== undefined;

  const pauseItem = makePauseResumeItem(paused, EPIC_HANDSHAKE_MENU_TEXT);
  const cancelItem = makeCancelItem(EPIC_HANDSHAKE_MENU_TEXT);

  const retrieveItem: Item = {
    label: `RETRIEVE LATE REPLIES (${lateCount})`,
    description:
      lateCount === 0
        ? "No pending replies right now."
        : "Copies to clipboard and clears the inbox.",
    iconPath: new vscode.ThemeIcon("mail"),
    action: "retrieve",
  };

  // Standard is shown as ADAPTIVE, the default, so the label is always
  // one the toggle can select.
  const rawCurrent = ws ? currentWaitMode(ws) : "standard";
  const current = rawCurrent === "standard" ? "adaptive" : rawCurrent;
  const next = nextWaitMode(current);
  // Locked mid-turn: the running turn already resolved its mode, and a
  // flip would put the flags out of step with it.
  const waitModeItem: Item | null = paused
    ? null
    : inFlight
      ? makeInFlightLockedItem(`WAIT MODE: ${waitModeLabel(current)}`)
      : {
          label: `WAIT MODE: ${waitModeLabel(current)}`,
          description: `Click to switch to ${waitModeLabel(next)}.`,
          iconPath: new vscode.ThemeIcon("wat321-square-bolt"),
          action: "wait-mode-toggle",
        };

  const sessionsItem: Item = {
    label: hasActiveCodexSession
      ? `MANAGE CODEX (S${sessionCounter})`
      : "MANAGE CODEX",
    description: "Switch, reset, delete, or change model settings.",
    iconPath: new vscode.ThemeIcon("wat321-square-info"),
    action: "manage-sessions",
  };

  // The OpenCode and Local LLM rows appear only when their backend can
  // take a dispatch: OpenCode Routes on, and for Local an endpoint set.
  // Each label carries its newest session alias, as the Codex row does.
  const openCodeEnabled = vscode.workspace
    .getConfiguration("wat321")
    .get<boolean>(SETTING.enableOpenCode, false);
  const localEndpoint = vscode.workspace
    .getConfiguration("wat321")
    .get<string>(SETTING.localEndpoint, "")
    .trim();
  const bridgeAliases = readAliases();
  const opencodeLatest = latestAlias(bridgeAliases.opencode);
  const localLatest = latestAlias(bridgeAliases.local);
  const opencodeSessionsItem: Item | null = openCodeEnabled
    ? {
        label: opencodeLatest
          ? `MANAGE OPENCODE (${opencodeLatest})`
          : "MANAGE OPENCODE",
        description: "List, resume, or manage OpenCode sessions.",
        iconPath: new vscode.ThemeIcon("wat321-square-info"),
        action: "manage-opencode-sessions",
      }
    : null;
  const localLlmSessionsItem: Item | null =
    openCodeEnabled && localEndpoint.length > 0
      ? {
          label: localLatest
            ? `MANAGE LOCAL LLM (${localLatest})`
            : "MANAGE LOCAL LLM",
          description: "List, resume, or manage local LLM sessions.",
          iconPath: new vscode.ThemeIcon("wat321-square-info"),
          action: "manage-local-llm-sessions",
        }
      : null;

  const clearErrorItem: Item | null =
    hasError && !paused
      ? {
          label: "CLEAR",
          description:
            "Clears bridge errors, only if there's something to clear.",
          detail: currentRecord?.lastError
            ? `Last error: ${currentRecord.lastError.slice(0, 120)}`
            : undefined,
          iconPath: new vscode.ThemeIcon("wat321-square-check"),
          action: "clear-error",
        }
      : null;

  // Always shown: its worth is that it works when nothing else does. It
  // does not touch the Codex VS Code extension.
  const restartBridgeItem: Item = {
    label: "RESTART EPIC HANDSHAKE BRIDGE",
    description: hasActiveCodexSession
      ? `Cancel, clear and restart bridge. Resumes (S${sessionCounter}) on next prompt.`
      : "Cancel, clear and restart bridge.",
    iconPath: new vscode.ThemeIcon("sync"),
    action: "restart-bridge",
  };

  const inFlightStatusItem = inFlight ? makeInFlightStatusItem(ws) : null;

  // Order: live status first while a turn runs, then retrieve, the
  // session menus, wait mode, clear, and restart. Pause and cancel
  // close every menu, sub-menus included, so the way out is always in
  // the same place.
  const items: Item[] = [
    ...(inFlightStatusItem ? [inFlightStatusItem] : []),
    retrieveItem,
    sessionsItem,
    ...(opencodeSessionsItem ? [opencodeSessionsItem] : []),
    ...(localLlmSessionsItem ? [localLlmSessionsItem] : []),
    ...(waitModeItem ? [waitModeItem] : []),
    ...(clearErrorItem ? [clearErrorItem] : []),
    restartBridgeItem,
    pauseItem,
    cancelItem,
  ];

  const pick = await vscode.window.showQuickPick(items, {
    title: `WAT321 Epic Handshake${paused ? " (paused)" : ""}`,
    placeHolder: "Choose an action",
  });
  if (!pick) return;

  const dispatch = createMenuDispatch({ reopenMainMenu: showMainMenu });
  await dispatch(pick.action, { ws, lateReplies, inFlight });
}
