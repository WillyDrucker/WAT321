import { existsSync, mkdirSync, renameSync } from "node:fs";
import { dirname } from "node:path";
import * as vscode from "vscode";
import { type DrainedReply, listLateReplies } from "../../engine/inbox/inboxReader";
import { workspaceHash } from "../../engine/workspaceHash";
import { makeBackItem, makeCancelItem, makePauseResumeItem } from "../../shared/ui/menuRows";
import { currentWorkspacePath, isPaused } from "../bridgeWindowState";
import { readReplyHold } from "../codexTurn/waitStatus";
import { EPIC_HANDSHAKE_MENU_TEXT, type Action, type DispatchAction } from "./menuActions";

/**
 * The late-reply pickers. A reply that arrives after Claude stopped
 * waiting for it stays in this workspace's inbox, and here the user
 * copies one to the clipboard or discards them all. A reply is taken
 * into the sent archive before anything is done with it, so one another
 * reader took is never copied.
 */

/** The replies the pickers offer: every pending one but a Codex reply
 * that a running wait is about to take. */
export function listOfferedLateReplies(ws: string | null): DrainedReply[] {
  if (!ws) return [];
  const isHeld = readReplyHold(workspaceHash(ws));
  return listLateReplies(ws).filter(
    (r) => !(r.target === "codex" && isHeld(r.envelope.replyToId, r.mtimeMs))
  );
}

/** Moves a reply into the sent archive: "moved", "left" when the move
 * failed with the file still in the inbox, or "gone" when another reader
 * took it first. Each reply carries its own destination, so no backend's
 * layout is known here. */
function takeReply(reply: DrainedReply): "moved" | "left" | "gone" {
  try {
    const sentDir = dirname(reply.sentDestPath);
    if (!existsSync(sentDir)) mkdirSync(sentDir, { recursive: true });
    renameSync(reply.fullPath, reply.sentDestPath);
    return "moved";
  } catch {
    return existsSync(reply.fullPath) ? "left" : "gone";
  }
}

function putBackReply(reply: DrainedReply): void {
  try {
    renameSync(reply.sentDestPath, reply.fullPath);
  } catch {
    // best-effort
  }
}

export async function discardAllLateReplies(
  replies: DrainedReply[]
): Promise<void> {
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

  const moved = replies.filter((r) => takeReply(r) === "moved").length;
  void vscode.window.showInformationMessage(
    `Discarded ${moved} late ${moved === 1 ? "reply" : "replies"}.`
  );
}

export async function showLateRepliesPicker(
  initialReplies: DrainedReply[],
  inFlight: boolean,
  dispatch: DispatchAction
): Promise<void> {
  // The picker reopens after each copy with the inbox read again, so
  // several replies can be taken in one visit and one that arrived
  // meanwhile is listed too.
  let replies = initialReplies;
  while (replies.length > 0) {
    const paused = isPaused();

    type RepliesPick =
      | (vscode.QuickPickItem & { rowKind: "reply"; reply: DrainedReply })
      | (vscode.QuickPickItem & { rowKind: "action"; action: Action });

    const replyItems: RepliesPick[] = replies.map((r) => ({
      rowKind: "reply",
      label: `${r.intent} reply (${r.sizeKb} KB)`,
      description: r.createdAt
        ? new Date(r.createdAt).toLocaleTimeString()
        : "",
      detail:
        r.body.slice(0, 200).replace(/\s+/g, " ") +
        (r.body.length > 200 ? "..." : ""),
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
        ws: currentWorkspacePath(),
        lateReplies: replies,
        inFlight,
      });
      return;
    }

    await copyReply(pick.reply);
    replies = listOfferedLateReplies(currentWorkspacePath());
  }
}

/** Takes the reply, then copies it. One another reader took since the
 * list was read is not copied, and one the clipboard refused goes back
 * to the inbox. */
async function copyReply(reply: DrainedReply): Promise<void> {
  const taken = takeReply(reply);
  if (taken === "gone") {
    void vscode.window.showInformationMessage(
      "That reply was already taken by another reader, so nothing was copied."
    );
    return;
  }
  try {
    await vscode.env.clipboard.writeText(reply.body);
  } catch {
    if (taken === "moved") putBackReply(reply);
    void vscode.window.showWarningMessage(
      "The reply could not be copied to the clipboard, so it stays in the inbox."
    );
    return;
  }
  void vscode.window.showInformationMessage(
    `Reply copied to clipboard (${reply.sizeKb} KB). Paste into your Claude prompt to share it with Claude.`
  );
}
