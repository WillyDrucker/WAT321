import { randomUUID } from "node:crypto";
import type { BridgeWaitMode } from "../../engine/bridgeTypes";
import { textIn, type JsonObject } from "../../engine/json";
import { listLateReplies, putBackReply, takeReply, type LateReply } from "../../engine/mailbox/lateReplies";
import { endWait, LONGEST_ADAPTIVE_WAIT_MS, runningWait, takeWait, type ReplyWait } from "../../engine/mailbox/replyWait";
import { sendPrompt } from "../../engine/mailbox/sentPrompts";
import { isBridgePaused } from "../../shared/bridge/bridgeFlags";
import { detachedReceipt } from "../detachedReceipt";
import { describeReply } from "../inbox";
import { failed, type ToolResult } from "../toolResult";
import { timeLimitMs } from "../waiting";
import { HAS_FOLDER, NEEDS_FOLDER, WORKSPACE_ID, WORKSPACE_PATH } from "../workspace";
import { waitForCodex } from "./codexWait";

/**
 * A question to Codex. The prompt goes into the workspace's mailbox, where a VS Code window takes it and runs
 * the turn. Replies nobody has collected yet come along with whatever this call returns.
 */

const USUAL_ADAPTIVE_SEC = 10 * 60;

export async function askCodex(args: JsonObject, waitMode: BridgeWaitMode, signal: AbortSignal): Promise<ToolResult> {
  const prompt = textIn(args, "prompt") ?? "";
  if (prompt.trim() === "") return failed("Expected a non-empty `prompt` argument for target=codex.");
  // Codex would only answer it like any message.
  if (/^\/?compact$/i.test(prompt.trim())) {
    return {
      body: "Compacting the Codex session is not a prompt, so nothing was sent. Read `bridge://docs/codex/compact` and run the command it gives.",
    };
  }
  if (!HAS_FOLDER) return failed(NEEDS_FOLDER);
  if (isBridgePaused(WORKSPACE_ID)) return { body: PAUSED };

  const id = randomUUID();
  const isDetached = waitMode === "fire-and-forget";
  const isAdaptive = waitMode === "adaptive";
  const limitMs = isAdaptive ? Math.min(timeLimitMs(args, USUAL_ADAPTIVE_SEC), LONGEST_ADAPTIVE_WAIT_MS) : timeLimitMs(args);
  // Codex runs one turn at a time. The wait is there before the prompt is, so of two sessions one gets by.
  const inTheWay = isDetached
    ? runningWait(WORKSPACE_ID)
    : await takeWait(WORKSPACE_ID, { promptId: id, timeoutSec: Math.round(limitMs / 1000), mode: isAdaptive ? "adaptive" : "sync" });
  if (inTheWay === "refused") return failed(CANT_WRITE);
  if (inTheWay !== null) return { body: busy(inTheWay) };
  try {
    const isSent = sendPrompt(WORKSPACE_ID, {
      id,
      kind: "outbound",
      target: "codex",
      createdAt: new Date().toISOString(),
      body: prompt,
      workspacePath: WORKSPACE_PATH,
      waitMode,
    });
    if (!isSent) return failed(CANT_WRITE);
    const late = listLateReplies(WORKSPACE_ID, ["codex"]).filter(takeReply);
    const answer = isDetached
      ? { body: detachedReceipt("Codex", id, " Your next `wat321_ask` to Codex brings it along too.") }
      : await waitForCodex(id, { isAdaptive, limitMs, signal });
    if (answer !== null) return { ...answer, body: [...late.map(describeLate), answer.body].join("\n\n---\n\n") };
    // Nobody reads what a cancelled call returns, so the replies wait for the next one.
    late.forEach(putBackReply);
    return { body: "Wait cancelled. The Codex reply will land in the bridge inbox." };
  } finally {
    if (!isDetached) endWait(WORKSPACE_ID, id);
  }
}

const describeLate = (reply: LateReply): string => describeReply(reply, "Late reply");

export const PAUSED = "Epic Handshake is paused, so nothing was sent. The user resumes it from the status bar widget.";
const CANT_WRITE =
  "The bridge could not write to its folder, ~/.wat321, so nothing was sent. Tell the user, since the same call would fail again until that is cleared.";

function busy({ startedAt }: ReplyWait): string {
  const seconds = Math.max(0, Math.round((Date.now() - startedAt) / 1000));
  return (
    `A Codex dispatch is already in flight on this workspace (started ${seconds}s ago), so nothing was sent. ` +
    "Codex runs one turn at a time, and a second dispatch only queues behind the first without replacing or speeding it up. " +
    "Wait for that turn to finish before sending another. Its reply returns to the call that is waiting on it, or lands in `wat321_bridge()` once that wait has ended."
  );
}
