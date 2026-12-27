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
 * The toast for a finished turn, the way `wat321.notifications` says. Auto is the system's while VS Code is
 * in the background, and its own while it's in front. One that fails isn't shown another way, since the user
 * picked this one.
 */

/** Tells whether a Codex turn was the bridge's own. The bridge hands it in, since the engine imports no
 * feature. */
interface BridgeToastProbes {
  /** The bridge's turn runs, or its reply is on the way back. */
  isActive(sessionId: string): boolean;
  /** The bridge has just delivered. True once, since Codex can write its transcript after that. */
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

/** A session that repeats itself gets one toast. */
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
  // On disk too. The question is usually about a toast that didn't come hours ago.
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
  // A bridge turn ends with Claude's own toast. Codex's would be a second one for the same thing.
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

  record({ ...baseDiag, outcome: "suppressed-unknown-mode" });
}

export function subscribeToNotifications(events: EventHub): vscode.Disposable {
  return events.on("session.responseComplete", handleResponseComplete);
}
