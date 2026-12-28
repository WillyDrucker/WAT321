import { findReply, takeReply, type LateReply } from "../../engine/mailbox/lateReplies";
import { isPromptWaiting, withdrawPrompt } from "../../engine/mailbox/sentPrompts";
import { HEARTBEAT_STALE_MS, readHeartbeats } from "../../engine/turnHeartbeat";
import type { ToolResult } from "../toolResult";
import { WORKSPACE_ID } from "../workspace";

/** Waiting for Codex's answer, up to a time limit or, adaptively, for as long as Codex shows signs of life. */

const LOOK_INTERVAL_MS = 500;

const TAKEN_ELSEWHERE =
  "Codex answered, but another reader took the reply from the bridge inbox first: a `wat321_bridge()` call in another session, or the list of late replies on the status bar.";
const STILL_COMING =
  "Its reply will land in the bridge inbox, so check `wat321_bridge()` for it. Do not send the prompt again, since a second copy only queues behind the first and runs again.";

/** Looks for the reply to a prompt for as long as `goesOn` says. */
export async function lookForReply(
  workspaceId: string,
  promptId: string,
  goesOn: () => boolean,
  signal?: AbortSignal
): Promise<LateReply | null> {
  while (!signal?.aborted) {
    // Asked first, so a reply that came in the last moment is still found.
    const isLast = !goesOn();
    const reply = findReply("codex", workspaceId, promptId);
    if (reply !== null || isLast) return reply;
    await new Promise((done) => setTimeout(done, LOOK_INTERVAL_MS));
  }
  return null;
}

/** The answer, or what became of the prompt when none came in time. Null when the call was cancelled. */
export async function waitForCodex(
  promptId: string,
  { isAdaptive, limitMs, signal }: { isAdaptive: boolean; limitMs: number; signal: AbortSignal }
): Promise<ToolResult | null> {
  const startedAt = Date.now();
  // A window has the same time to take the prompt as a turn has between two signs.
  let aliveAt = startedAt;
  const goesOn = (): boolean => {
    if (Date.now() - startedAt >= limitMs) return false;
    if (isAdaptive) aliveAt = Math.max(aliveAt, lastSignAt(promptId));
    return !isAdaptive || Date.now() - aliveAt < HEARTBEAT_STALE_MS;
  };
  const reply = await lookForReply(WORKSPACE_ID, promptId, goesOn, signal);
  if (signal.aborted) return null;
  if (reply !== null) return takeReply(reply) ? { body: reply.envelope.body, error: reply.envelope.error } : { body: TAKEN_ELSEWHERE };
  return { body: whyNoReply(promptId, { isAdaptive, limitMs, startedAt, aliveAt }) };
}

/** For a wait that ended without one. The turn may well go on, so it's no failure. */
function whyNoReply(
  promptId: string,
  { isAdaptive, limitMs, startedAt, aliveAt }: { isAdaptive: boolean; limitMs: number; startedAt: number; aliveAt: number }
): string {
  const isTimeUp = Date.now() - startedAt >= limitMs;
  const seconds = Math.round((isTimeUp ? limitMs : Date.now() - aliveAt) / 1000);
  if (isPromptWaiting("codex", WORKSPACE_ID, promptId)) {
    if (Date.now() - lastSignAt(promptId) < HEARTBEAT_STALE_MS) {
      return `No reply from Codex within ${seconds}s. The prompt is queued behind another Codex turn on this workspace and runs when that turn ends. ${STILL_COMING}`;
    }
    // Left there, it would run whenever a window next opens.
    if (withdrawPrompt("codex", WORKSPACE_ID, promptId)) {
      return `The bridge did not start the prompt within ${seconds}s, so it was withdrawn and nothing ran. Either this workspace is not open in VS Code with Epic Handshake enabled, or the bridge is stuck on another turn, which Restart Epic Handshake Bridge in the status bar clears. Send the prompt again after that.`;
    }
  }
  if (isTimeUp) {
    const limit = isAdaptive ? `This is the longest an adaptive wait was allowed to go on.` : "";
    return [`No reply from Codex within ${seconds}s. The turn is still running.`, limit, STILL_COMING].filter(Boolean).join(" ");
  }
  return (
    `Adaptive wait aborted for dispatch ${promptId} - no heartbeat from the bridge dispatcher for ${seconds}s (threshold ${HEARTBEAT_STALE_MS / 1000}s). ` +
    "Codex may have hung or VS Code may have closed, so check the WAT321: Epic Handshake output channel for detail. " +
    "If Codex finishes after this, the reply will land in the bridge inbox and is retrievable via `wat321_bridge()`."
  );
}

/** When Codex was last seen at work for a prompt: on its own turn, or while it's queued on the one ahead.
 * A finished turn's heartbeat stays for the status bar, and is no turn ahead. */
function lastSignAt(promptId: string): number {
  const beats = readHeartbeats(WORKSPACE_ID).filter(({ target }) => target === "codex");
  const own = beats.find(({ dispatchId }) => dispatchId === promptId);
  if (own !== undefined) return own.lastProgressAt;
  return Math.max(0, ...beats.filter(({ stage }) => stage !== "complete").map(({ lastProgressAt }) => lastProgressAt));
}
