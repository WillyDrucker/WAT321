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
  resume: "Re-enables Claude to Codex prompts.",
  cancel: "Request to stop current turn.",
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
