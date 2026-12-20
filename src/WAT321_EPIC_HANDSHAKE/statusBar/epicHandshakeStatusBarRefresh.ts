import { existsSync } from "node:fs";
import * as vscode from "vscode";
import type { BridgeStage, BridgeTarget, BridgeWaitMode } from "../../engine/bridgeTypes";
import type { InboxCoordinator } from "../../engine/inbox/inboxCoordinator";
import { workspaceHash } from "../../engine/workspaceHash";
import { readOpenCodeDispatchCall } from "../../shared/bridge/openCodeDispatchHeartbeat";
import type { BridgeStageCoordinator } from "../bridgeStage/bridgeStageCoordinator";
import { currentWorkspacePath, isBridgeBusy } from "../bridgeWindowState";
import { loadBridgeThreadRecordIfExists } from "../codexThread/threadRecord";
import { isAdaptive } from "../codexTurn/waitMode";
import { processingFlagPath } from "../epicHandshakePaths";
import { MailPulse } from "./epicHandshakeMailPulse";
import { adaptiveStageCycle } from "./stageGlyphs";
import { isWaitModeFlashActive } from "./waitModeFlash";

/**
 * Picks the Epic Handshake widget's glyph, once a second while the
 * bridge is on. First match wins: paused, stage walk, sending,
 * processing, delivered, returning, OpenCode dispatch, wait-mode flash,
 * late-reply mail, bridge error, idle. Blinking frames come from
 * wall-clock parity, so that one-second cadence is the only timer.
 */

/** How long the delivered check holds. */
const DELIVERED_HOLD_MS = 2000;
/** How recent the last successful delivery must be for a finished
 * stage walk to arm the delivered check. Far wider than the hold, so a
 * long turn's walk still arms it when it settles. */
const DELIVERED_SUCCESS_WINDOW_MS = 60_000;
/** Floor on the sending animation, so a fast reply never skips it. */
const SENDING_MIN_MS = 3_000;

interface RefreshState {
  mail: MailPulse;
  deliveredShownAt: number | null;
  prevWalkerActive: boolean;
  sendingStartedAt: number | null;
  lastText: string | undefined;
}

export function createInitialRefreshState(): RefreshState {
  return {
    mail: new MailPulse(),
    deliveredShownAt: null,
    prevWalkerActive: false,
    sendingStartedAt: null,
    lastText: undefined,
  };
}

export interface RefreshContext {
  item: vscode.StatusBarItem;
  bridgeStage: BridgeStageCoordinator;
  lateReplyInbox: InboxCoordinator;
  state: RefreshState;
}

/** A finished Claude turn re-pulses the mail glyph while a late reply
 * is still waiting. */
export function onClaudeResponseComplete(
  state: RefreshState,
  lateReplyInbox: InboxCoordinator
): void {
  if (currentWorkspacePath() === null) return;
  if (lateReplyInbox.snapshot().pendingCount === 0) return;
  state.mail.onClaudeResponseComplete(Date.now());
}

/** Whether a call plays the numbered walk. A Codex call does when it
 * runs adaptive. An OpenCode or local call has no adaptive mode of its
 * own, so one its caller waits for walks under the adaptive preference. */
function walksStages(
  mode: BridgeWaitMode,
  target: BridgeTarget,
  preferAdaptive: boolean
): boolean {
  if (target === "codex") return mode === "adaptive";
  return preferAdaptive && mode !== "fire-and-forget";
}

/** The stage shown for an OpenCode or Local LLM dispatch while no turn
 * heartbeat has latched one: a walk by elapsed time that rests on
 * `working`. */
function syntheticOpenCodeStage(elapsedMs: number): BridgeStage {
  if (elapsedMs < 3_000) return "dispatched";
  if (elapsedMs < 8_000) return "received";
  return "working";
}

export function refreshEpicHandshakeItem(
  ctx: RefreshContext,
  opts: { enabled: boolean; workspacePath: string | null }
): void {
  const { item, bridgeStage, lateReplyInbox, state } = ctx;

  if (!opts.enabled) {
    item.hide();
    state.deliveredShownAt = null;
    return;
  }

  const snapshot = bridgeStage.snapshot();
  const wsHash = opts.workspacePath ? workspaceHash(opts.workspacePath) : null;
  const rec = opts.workspacePath
    ? loadBridgeThreadRecordIfExists(opts.workspacePath)
    : null;
  const fails = rec?.consecutiveFailures ?? 0;
  const inFlight = isBridgeBusy(opts.workspacePath);
  const processing = wsHash ? existsSync(processingFlagPath(wsHash)) : false;
  const returning = snapshot.returning;
  const now = Date.now();
  const oneHz = Math.floor(now / 1000) % 2 === 0;

  // Sending is a turn in flight that has not reached processing. Its
  // start is kept for the floor below and dropped when the turn ends.
  const sendingActive = inFlight && !processing && !returning;
  if (sendingActive && state.sendingStartedAt === null) {
    state.sendingStartedAt = now;
  } else if (!inFlight && !processing) {
    state.sendingStartedAt = null;
  }
  const sendingElapsed =
    state.sendingStartedAt !== null ? now - state.sendingStartedAt : Infinity;
  const showSendingOverride = processing && sendingElapsed < SENDING_MIN_MS;

  const inboxSnapshot = lateReplyInbox.snapshot();
  const pendingCount = opts.workspacePath ? inboxSnapshot.pendingCount : 0;
  if (pendingCount === 0) state.mail.reset();

  // The numbered walk is adaptive's animation, and the arrow and info
  // animations belong to standard and fire-and-forget. A call in flight
  // shows its own mode, and the preference shows while none is.
  const preferAdaptive = opts.workspacePath ? isAdaptive(opts.workspacePath) : false;
  const adaptive =
    opts.workspacePath !== null &&
    walksStages(snapshot.waitMode, snapshot.heartbeat?.target ?? "codex", preferAdaptive);
  const walkerActive = adaptive && snapshot.latchedStage !== null;

  // The walk ending arms the delivered check, and only after a recent
  // successful delivery, so a cancelled or failed turn never shows it.
  const lastSuccessMs = rec?.lastSuccessAt
    ? new Date(rec.lastSuccessAt).getTime()
    : 0;
  if (
    state.prevWalkerActive &&
    !walkerActive &&
    lastSuccessMs > 0 &&
    now - lastSuccessMs < DELIVERED_SUCCESS_WINDOW_MS
  ) {
    state.deliveredShownAt = now;
  }
  state.prevWalkerActive = walkerActive;
  const justDelivered =
    state.deliveredShownAt !== null &&
    now - state.deliveredShownAt < DELIVERED_HOLD_MS;
  if (!justDelivered) state.deliveredShownAt = null;

  const openCodeCall = wsHash ? readOpenCodeDispatchCall() : null;

  // Until the first heartbeat lands there is no latched stage, and an
  // adaptive turn shows stage 1 so the walk never opens on the arrow.
  const stageFrame = (): string =>
    adaptiveStageCycle(snapshot.latchedStage ?? "dispatched", oneHz, returning);

  let icon: string;
  if (snapshot.paused) {
    icon = "$(wat321-square-pause)";
  } else if (walkerActive && snapshot.latchedStage !== null) {
    icon = adaptiveStageCycle(snapshot.latchedStage, oneHz, returning);
  } else if (!returning && (sendingActive || showSendingOverride)) {
    icon = adaptive
      ? stageFrame()
      : oneHz
        ? "$(wat321-square-arrow-right)"
        : "$(wat321-square)";
  } else if (processing) {
    icon = adaptive
      ? stageFrame()
      : oneHz
        ? "$(wat321-square-info)"
        : "$(wat321-square)";
  } else if (justDelivered) {
    // Ahead of `returning`, so a fast turn does not flash the return
    // arrow between the walk ending and the check.
    icon = "$(wat321-square-check)";
  } else if (returning) {
    icon = oneHz ? "$(wat321-square-arrow-left)" : "$(wat321-square)";
  } else if (openCodeCall !== null) {
    const elapsedMs = Math.max(0, now - openCodeCall.startedAtMs);
    icon = walksStages(openCodeCall.waitMode, "opencode", preferAdaptive)
      ? adaptiveStageCycle(syntheticOpenCodeStage(elapsedMs), oneHz, false)
      : oneHz
        ? "$(wat321-square-arrow-right)"
        : "$(wat321-square)";
  } else if (isWaitModeFlashActive(now, wsHash)) {
    // Held solid: the flash spans only two or three refreshes, too few
    // to read as a blink.
    icon = "$(wat321-square-bolt)";
  } else if (pendingCount > 0) {
    icon = state.mail.glyph(now, inboxSnapshot.newestAgeMs, oneHz);
  } else if (fails > 0) {
    icon = "$(wat321-square-alert)";
  } else {
    icon = "$(wat321-epic-handshake)";
  }

  if (icon !== state.lastText) {
    item.text = icon;
    state.lastText = icon;
  }
  item.show();
}
