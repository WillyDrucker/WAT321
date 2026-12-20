import * as vscode from "vscode";
import type { DrainedReply } from "../../engine/inbox/inboxReader";
import type { MenuRowText } from "../../shared/ui/menuRows";

/**
 * What every Epic Handshake QuickPick shares: the action vocabulary,
 * the row shape, the context a pick dispatches with, and the row that
 * stands in for an action locked mid-turn. The pause, cancel, and back
 * rows come from `shared/ui/menuRows.ts`.
 */

/** Every action a menu row can fire, main menu and sub-menus alike. */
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
  | "codex-defaults"
  | "manage-sessions"
  | "manage-opencode-sessions"
  | "manage-local-llm-sessions"
  | "repair-sessions"
  | "in-flight-info"
  | "in-flight-locked"
  | "back";

export type Item = vscode.QuickPickItem & { action: Action };

/** Description copy for the shared pause, resume, and cancel rows. */
export const EPIC_HANDSHAKE_MENU_TEXT: MenuRowText = {
  pause: "Blocks new prompts until you resume.",
  resume: "Re-enables Claude to Codex prompts.",
  cancel: "Request to stop current turn.",
};

/** What a value sub-picker hands back to its parent: a new value, a
 * plain close (dismissed, back, pause, resume), or the cancel row,
 * which the parent runs as the cancel action. */
export type PickResult<TValue> =
  | { kind: "cancelled" }
  | { kind: "cancel-turn" }
  | { kind: "picked"; value: TValue };

/** What a pick dispatches with. `inFlight` is the busy state its menu
 * was drawn with, which a sub-picker reuses to lock its rows. The
 * dispatch reads the state again before any action a turn must block. */
export interface ActionContext {
  ws: string | null;
  lateReplies: DrainedReply[];
  inFlight: boolean;
}

/** The dispatch every picker receives, so none imports the switch. */
export type DispatchAction = (
  action: Action,
  ctx: ActionContext
) => Promise<void>;

/** The row shown in place of an action a running turn locks. A
 * QuickPick row cannot be greyed out, so the lock is a label suffix, a
 * lock icon, and a click that only explains itself. */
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
