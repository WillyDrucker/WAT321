import { randomUUID } from "node:crypto";
import { COMPACT_INTENT } from "../../engine/mailbox/envelope";
import { takeReply } from "../../engine/mailbox/lateReplies";
import { isPromptWaiting, sendPrompt, withdrawPrompt } from "../../engine/mailbox/sentPrompts";
import { NO_FOLDER_ID } from "../../engine/workspaceHash";
import { isBridgePaused } from "../../shared/bridge/bridgeFlags";
import { NEEDS_FOLDER, WORKSPACE_PATH } from "../workspace";
import { lookForReply } from "./codexWait";

/**
 * Has a VS Code window compact the workspace's Codex session. It waits between turns like a prompt, and one
 * line says how it went, with an exit code of 0 when it did. Claude runs this from its shell, so the bridge
 * needs no fourth tool for it.
 */

const MINUTES = 6;

async function compact(workspaceId: string): Promise<{ line: string; isDone: boolean }> {
  const notDone = (line: string) => ({ line, isDone: false });
  if (workspaceId === NO_FOLDER_ID) return notDone(NEEDS_FOLDER);
  if (isBridgePaused(workspaceId)) {
    return notDone("Epic Handshake is paused, so nothing was compacted. Resume it from the status bar widget first.");
  }
  const id = randomUUID();
  const isSent = sendPrompt(workspaceId, {
    id,
    kind: "outbound",
    target: "codex",
    createdAt: new Date().toISOString(),
    body: "Compact this session.",
    workspacePath: WORKSPACE_PATH,
    intent: COMPACT_INTENT,
  });
  if (!isSent) return notDone("The bridge could not write to its folder, ~/.wat321, so nothing was compacted.");

  const until = Date.now() + MINUTES * 60_000;
  const reply = await lookForReply(workspaceId, id, () => Date.now() < until);
  if (reply !== null) {
    takeReply(reply);
    return { line: reply.envelope.body, isDone: !reply.envelope.error };
  }
  // It must not run later, when a window opens and finds it there.
  if (isPromptWaiting("codex", workspaceId, id) && withdrawPrompt("codex", workspaceId, id)) {
    return notDone(
      `The bridge did not get to the request within ${MINUTES} minutes, so nothing was compacted. Either Codex is still busy with a turn, or this workspace is not open in VS Code with Epic Handshake enabled.`
    );
  }
  return notDone(
    `Codex was still compacting after ${MINUTES} minutes. Its result will land in the bridge inbox, so check \`wat321_bridge()\` instead of compacting again.`
  );
}

const [, , workspaceId = ""] = process.argv;
if (/^[\w-]+$/.test(workspaceId)) {
  void compact(workspaceId).then(({ line, isDone }) => {
    process.stdout.write(`${line}\n`);
    process.exitCode = isDone ? 0 : 1;
  });
} else {
  process.stderr.write("Usage: node compactSession.mjs <workspace-id>. The exact command is in bridge://docs/codex/compact.\n");
  process.exitCode = 2;
}
