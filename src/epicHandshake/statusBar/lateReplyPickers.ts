import * as vscode from "vscode";
import { type LateReply, listLateReplies, putBackReply, takeReply } from "../../engine/mailbox/lateReplies";
import { openWorkspacePath } from "../../engine/openWorkspace";
import { workspaceHash } from "../../engine/workspaceHash";
import { makeBackItem, makeCancelItem, makePauseResumeItem } from "../../shared/ui/menuRows";
import { isPaused } from "../bridgeWindowState";
import { EPIC_HANDSHAKE_MENU_TEXT, type Action, type DispatchAction } from "./menuActions";

/** The menu of late replies: the user copies one to the clipboard, or discards them all. */

export function listOfferedLateReplies(ws: string | null): LateReply[] {
  return ws ? listLateReplies(workspaceHash(ws)) : [];
}

export async function discardAllLateReplies(replies: LateReply[]): Promise<void> {
  if (replies.length === 0) return;
  const label = `Discard ${replies.length} late ${
    replies.length > 1 ? "replies" : "reply"
  }?`;
  const confirm = await vscode.window.showWarningMessage(
    `${label} They leave the inbox unread and move to the sent/ archive.`,
    "Discard",
    "Cancel"
  );
  if (confirm !== "Discard") return;

  const moved = replies.filter(takeReply).length;
  void vscode.window.showInformationMessage(
    `Discarded ${moved} late ${moved === 1 ? "reply" : "replies"}.`
  );
}

export async function showLateRepliesPicker(
  initialReplies: LateReply[],
  inFlight: boolean,
  dispatch: DispatchAction
): Promise<void> {
  // It opens again after each copy, with what came in meanwhile.
  let replies = initialReplies;
  while (replies.length > 0) {
    const paused = isPaused();

    type RepliesPick =
      | (vscode.QuickPickItem & { rowKind: "reply"; reply: LateReply })
      | (vscode.QuickPickItem & { rowKind: "action"; action: Action });

    const replyItems: RepliesPick[] = replies.map((r) => ({
      rowKind: "reply",
      label: `${senderOf(r)}${r.envelope.error ? " failed" : ""} (${r.sizeKb} KB)`,
      description: new Date(r.arrivedAt).toLocaleTimeString(),
      detail: r.envelope.body.slice(0, 200).replace(/\s+/g, " ") + (r.envelope.body.length > 200 ? "..." : ""),
      iconPath: new vscode.ThemeIcon("mail"),
      reply: r,
    }));

    const discardItem: RepliesPick = {
      rowKind: "action",
      label: `Discard all remaining (${replies.length})`,
      description: "Clear the inbox without reading.",
      detail: "Confirmation required.",
      iconPath: new vscode.ThemeIcon("trash"),
      action: "discard-mail",
    };

    const items: RepliesPick[] = [
      { ...makeBackItem(), rowKind: "action" as const },
      ...replyItems,
      discardItem,
      { ...makePauseResumeItem(paused, EPIC_HANDSHAKE_MENU_TEXT), rowKind: "action" as const },
      { ...makeCancelItem(EPIC_HANDSHAKE_MENU_TEXT), rowKind: "action" as const },
    ];

    const pick = await vscode.window.showQuickPick<RepliesPick>(items, {
      title: `Late replies (${replies.length})${paused ? " - paused" : ""}`,
      placeHolder: "Pick a reply to copy, or choose an action",
    });
    if (!pick) return;

    if (pick.rowKind === "action") {
      await dispatch(pick.action, {
        ws: openWorkspacePath(),
        lateReplies: replies,
        inFlight,
      });
      return;
    }

    await copyReply(pick.reply);
    replies = listOfferedLateReplies(openWorkspacePath());
  }
}

function senderOf({ envelope }: LateReply): string {
  return envelope.alias ?? { codex: "Codex", opencode: "OpenCode", local: "Local LLM" }[envelope.target];
}

/** Taken first and then copied, so nobody else gets it as well. What the clipboard refuses goes back. */
async function copyReply(reply: LateReply): Promise<void> {
  if (!takeReply(reply)) {
    void vscode.window.showInformationMessage(
      "That reply was already taken by another reader, so nothing was copied."
    );
    return;
  }
  try {
    await vscode.env.clipboard.writeText(reply.envelope.body);
  } catch {
    putBackReply(reply);
    void vscode.window.showWarningMessage(
      "The reply could not be copied to the clipboard, so it stays in the inbox."
    );
    return;
  }
  void vscode.window.showInformationMessage(
    `Reply copied to clipboard (${reply.sizeKb} KB). Paste into your Claude prompt to share it with Claude.`
  );
}
