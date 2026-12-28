import * as vscode from "vscode";
import type { LateReply } from "../../engine/mailbox/lateReplies";
import type { MenuRowText } from "../../shared/ui/menuRows";

/** What the bridge's menus have in common: what a row can do, and what a pick hands on. */

export type Action =
  | "compact"
  | "reset"
  | "delete"
  | "delete-all"
  | "pause"
  | "resume"
  | "retrieve"
  | "discard-mail"
  | "recover"
  | "clear-error"
  | "cancel"
  | "restart-bridge"
  | "wait-mode-toggle"
  | "codex-settings"
  | "manage-sessions"
  | "manage-opencode-sessions"
  | "manage-local-llm-sessions"
  | "repair-sessions"
  | "in-flight-info"
  | "in-flight-locked"
  | "back";

export type Item = vscode.QuickPickItem & { action: Action };

/** What the rows for pause, resume and cancel say here. */
export const EPIC_HANDSHAKE_MENU_TEXT: MenuRowText = {
  pause: "Blocks new prompts until you resume.",
  resume: "Lets new prompts through again.",
  cancel: "Request to stop Codex's current turn.",
};

/** `inFlight` is whether a turn ran when the menu was drawn. Whoever changes something looks again. */
export interface ActionContext {
  ws: string | null;
  lateReplies: LateReply[];
  inFlight: boolean;
}

/** Handed to each menu, so that none of them imports the one that opens them all. */
export type DispatchAction = (
  action: Action,
  ctx: ActionContext
) => Promise<void>;

/** For a pick that didn't get to the disk, so the menu goes on showing the old one. */
export function warnNotSaved(): void {
  void vscode.window.showWarningMessage("Epic Handshake: the session change could not be saved. Try again.");
}

/** A row can't be greyed out, so a locked one says it, has a lock and explains itself on a click. */
export function makeInFlightLockedItem(
  originalLabel: string,
  description?: string
): Item {
  return {
    label: `${originalLabel} (Disabled - Message In-Flight)`,
    description: description ?? "Unlocks automatically when the bridge turn finishes.",
    iconPath: new vscode.ThemeIcon("lock"),
    action: "in-flight-locked",
  };
}
