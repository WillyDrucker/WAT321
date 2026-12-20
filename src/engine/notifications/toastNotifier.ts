import * as vscode from "vscode";
import { logNotifEvent } from "./notifEventLog";
import { tryClaimNotification } from "./multiWindowDedup";
import type { ProviderKey } from "../contracts";
import type { AppEvents, EventHub } from "../eventHub";
import {
  showInAppNotification,
  showSystemNotification,
} from "./notificationPlatforms";
import { SETTING } from "../settingsKeys";

/**
 * Delivers the response-complete toast under `wat321.notifications.*`:
 * a mode ("Off", "Auto", "System Notifications", "In-App") and a switch
 * per provider. Auto picks system when the editor is unfocused and
 * in-app when focused, and an unknown mode sends nothing. A system
 * toast that fails is recorded for the health command and never re-sent
 * another way, so the user is not surprised by a second channel.
 */

/** How the notifier asks the Epic Handshake tier whether a Codex
 * completion was the bridge's own. The tier wires these in, since the
 * engine never imports a tool. */
interface BridgeToastProbes {
  /** A bridge turn on this Codex session is in flight or still playing
   * its return. */
  isActive(sessionId: string): boolean;
  /** The bridge delivered this session's reply moments ago. Reads that
   * mark once, which covers a Codex transcript write that lands after
   * `isActive` has gone false. */
  consumeCompletion(sessionId: string): boolean;
}

let bridgeProbes: BridgeToastProbes | null = null;

export function setBridgeToastProbes(probes: BridgeToastProbes | null): void {
  bridgeProbes = probes;
}

function isCodexToastSuppressionEnabled(): boolean {
  return vscode.workspace
    .getConfiguration("wat321")
    .get<boolean>(SETTING.epicHandshakeSuppressCodexNotifications, true);
}

/** One session repeating collapses to one toast. Other sessions are
 * not held back by it. */
const NOTIFICATION_COOLDOWN_MS = 10_000;
const MAX_SESSION_TITLE_LENGTH = 40;
const MAX_PREVIEW_LENGTH = 200;
const DIAGNOSTIC_RING_SIZE = 20;

const lastNotificationTime = new Map<string, number>();

function cooldownKey(provider: ProviderKey, sessionId: string): string {
  return `${provider}::${sessionId}`;
}

type NotificationOutcome =
  | "system"
  | "in-app"
  | "system-failed"
  | "suppressed-cooldown"
  | "suppressed-provider"
  | "suppressed-off"
  | "suppressed-unknown-mode"
  | "suppressed-epic-handshake"
  | "suppressed-multi-window";

interface NotificationDiagnostic {
  at: number;
  provider: ProviderKey;
  mode: string;
  outcome: NotificationOutcome;
  focused: boolean;
  sessionId: string;
}

const diagnostics: NotificationDiagnostic[] = [];

export function getNotificationDiagnostics(): readonly NotificationDiagnostic[] {
  return [...diagnostics];
}

function record(entry: NotificationDiagnostic): void {
  diagnostics.push(entry);
  if (diagnostics.length > DIAGNOSTIC_RING_SIZE) {
    diagnostics.splice(0, diagnostics.length - DIAGNOSTIC_RING_SIZE);
  }
  // Also on disk, since the ring above is gone after a reload and the
  // question is usually about a toast that did not fire hours ago.
  logNotifEvent({
    at: entry.at,
    kind: "notifier-decision",
    provider: entry.provider,
    sessionId: entry.sessionId,
    mode: entry.mode,
    outcome: entry.outcome,
    focused: entry.focused,
  });
}

function getConfig(): vscode.WorkspaceConfiguration {
  return vscode.workspace.getConfiguration("wat321");
}

function getMode(): string {
  return getConfig().get<string>(SETTING.notificationsMode, "System Notifications");
}

export function isNotificationsEnabled(): boolean {
  return getMode() !== "Off";
}

function isProviderEnabled(provider: ProviderKey): boolean {
  const key = provider === "claude"
    ? SETTING.notificationsClaude
    : SETTING.notificationsCodex;
  return getConfig().get<boolean>(key, true);
}

function truncateSessionTitle(title: string | null): string {
  if (!title) return "";
  const oneLine = title.replace(/[\r\n]+/g, " ").trim();
  if (oneLine.length <= MAX_SESSION_TITLE_LENGTH) return oneLine;
  return `${oneLine.slice(0, MAX_SESSION_TITLE_LENGTH - 1).trimEnd()}\u2026`;
}

function truncatePreview(text: string | null): string {
  if (!text) return "";
  const clean = text
    .replace(/[\r\n]+/g, " ")
    .replace(/\s{2,}/g, " ")
    .trim();
  if (clean.length <= MAX_PREVIEW_LENGTH) return clean;
  return `${clean.slice(0, MAX_PREVIEW_LENGTH - 1).trimEnd()}\u2026`;
}

function handleResponseComplete(
  payload: AppEvents["session.responseComplete"]
): void {
  const focused = vscode.window.state.focused;
  const mode = getMode();
  const now = Date.now();
  const baseDiag = {
    at: now,
    provider: payload.provider,
    mode,
    focused,
    sessionId: payload.sessionId,
  };

  if (mode === "Off") {
    record({ ...baseDiag, outcome: "suppressed-off" });
    return;
  }
  if (!isProviderEnabled(payload.provider)) {
    record({ ...baseDiag, outcome: "suppressed-provider" });
    return;
  }
  // A bridge turn ends with Claude's own toast, as its tool result
  // comes back. Codex's toast for the same reply would be a second one
  // about one event, so it is held. Claude's toasts never are, and a
  // Codex session the user works in directly keeps its own.
  if (
    payload.provider === "codex" &&
    isCodexToastSuppressionEnabled() &&
    (bridgeProbes?.isActive(payload.sessionId) === true ||
      bridgeProbes?.consumeCompletion(payload.sessionId) === true)
  ) {
    record({ ...baseDiag, outcome: "suppressed-epic-handshake" });
    return;
  }

  const ckey = cooldownKey(payload.provider, payload.sessionId);
  const lastTime = lastNotificationTime.get(ckey) ?? 0;
  if (now - lastTime < NOTIFICATION_COOLDOWN_MS) {
    record({ ...baseDiag, outcome: "suppressed-cooldown" });
    return;
  }

  // Two windows can both see one completion. Only the window that
  // claims it delivers.
  const dedup = tryClaimNotification(payload.sessionId, payload.completionMs);
  logNotifEvent({
    at: now,
    kind: "dedup-decision",
    provider: payload.provider,
    sessionId: payload.sessionId,
    completionBucket: dedup.bucket,
    claimed: dedup.claimed,
  });
  if (!dedup.claimed) {
    record({ ...baseDiag, outcome: "suppressed-multi-window" });
    return;
  }
  // Stamped only by the window that delivers.
  lastNotificationTime.set(ckey, now);

  const title = truncateSessionTitle(payload.sessionTitle || null);
  const preview = truncatePreview(payload.responsePreview || null);
  const header = payload.label
    ? `${payload.displayName} (${payload.label})`
    : payload.displayName;

  const wantSystem = mode === "System Notifications" || (mode === "Auto" && !focused);
  const wantInApp = mode === "In-App" || (mode === "Auto" && focused);

  if (wantSystem) {
    const ok = showSystemNotification(header, title, preview);
    record({ ...baseDiag, outcome: ok ? "system" : "system-failed" });
    return;
  }

  if (wantInApp) {
    showInAppNotification(header, title, preview);
    record({ ...baseDiag, outcome: "in-app" });
    return;
  }

  // An unknown mode sends nothing.
  record({ ...baseDiag, outcome: "suppressed-unknown-mode" });
}

export function subscribeToNotifications(events: EventHub): vscode.Disposable {
  return events.on("session.responseComplete", handleResponseComplete);
}
