import { formatDuration } from "../engine/durationFormat";
import type { JsonObject } from "../engine/json";
import { textIn } from "../engine/json";
import { listLateReplies, takeReply, type LateReply } from "../engine/mailbox/lateReplies";
import { listSentPrompts } from "../engine/mailbox/sentPrompts";
import { HEARTBEAT_STALE_MS, readHeartbeats } from "../engine/turnHeartbeat";
import { failed, type ToolResult } from "./toolResult";
import { WORKSPACE_ID } from "./workspace";

/** The replies nobody waited for: Claude collects them, or hears what is still on its way. */

/** A window takes a prompt at once, so one left alone for this long has none. */
const UNNOTICED_MS = 30_000;

/** Hands over every reply, or the one with this id, its own or that of the prompt it answers. A backend that
 * was turned off since still gets its replies through. */
export function collectReplies(args: JsonObject): ToolResult {
  // It was a field once, with this one value. Anything else is a call for something the tool doesn't do.
  const { action } = args;
  if (action !== undefined && action !== null && action !== "consume") {
    return failed(
      `wat321_bridge: unknown action '${JSON.stringify(action)}'. The tool drains the inbox - omit \`action\` entirely. No action was taken and nothing was consumed.`
    );
  }
  const wanted = textIn(args, "reply_id")?.trim() ?? "";
  const waiting = listLateReplies(WORKSPACE_ID);
  const matching = wanted === "" ? waiting : waiting.filter(({ envelope }) => [envelope.id, envelope.replyToId].includes(wanted));
  const taken = matching.filter(takeReply);
  if (taken.length > 0) return { body: taken.map((reply) => describeReply(reply)).join("\n\n---\n\n") };
  if (matching.length === 0 && waiting.length > 0) {
    return failed(
      `No reply matching id '${wanted}' in the bridge inbox. Pending ids: ${waiting.map(({ envelope }) => envelope.id).join(", ")}.`
    );
  }
  return { body: describeInFlight() };
}

/** A reply under a line that says whose it is and which prompt it answers. */
export function describeReply({ envelope }: LateReply, kind = "Reply"): string {
  const { target, alias, replyToId, createdAt, body } = envelope;
  const from = target === "codex" ? "Codex" : `${alias ?? target} (${target})`;
  return `[${kind} from ${from}, ${replyToId === undefined ? "" : `dispatch ${replyToId}, `}originally sent ${createdAt}]\n${body}`;
}

/** What to say when no reply is there: the prompts that have none yet, and what to make of that. */
function describeInFlight(): string {
  const beats = new Map(readHeartbeats(WORKSPACE_ID).map((beat) => [beat.dispatchId, beat]));
  const prompts = listSentPrompts(WORKSPACE_ID).map(({ prompt, sentAt, isTaken }) => {
    const beat = beats.get(prompt.id);
    const quietMs = beat === undefined ? 0 : Date.now() - beat.lastProgressAt;
    return { prompt, ageMs: Date.now() - sentAt, isTaken, stage: beat?.stage, quietMs, isStuck: quietMs > HEARTBEAT_STALE_MS };
  });
  if (prompts.length === 0) {
    return "No pending replies in the bridge inbox, and no in-flight fire-and-forget dispatches detected. Nothing to wait on - if the user expected a reply, the dispatch may have never been queued (re-issue) or it already drained on a previous `wat321_bridge()` call.";
  }
  const lines = prompts.map(({ prompt, ageMs, isTaken, stage, quietMs, isStuck }) => {
    const name = prompt.alias === undefined || prompt.alias === prompt.target ? prompt.target : `${prompt.target} to ${prompt.alias}`;
    const state = isStuck ? "appears stuck" : isTaken ? "working" : "queued";
    const details = [state, `${formatDuration(ageMs)} old`, ...(stage ? [`stage=${stage}`] : []), `id=${prompt.id}`];
    const quiet = isStuck ? ` - no sign of life for ${formatDuration(quietMs)}, may be wedged` : "";
    return `  - ${name} (${details.join(", ")})${quiet}${prompt.promptPreview ? ` "${prompt.promptPreview}"` : ""}`;
  });
  return [
    `No replies have landed yet. ${prompts.length} dispatch${prompts.length === 1 ? " is" : "es are"} still in flight:`,
    lines.join("\n"),
    adviceFor(prompts),
  ].join("\n\n");
}

function adviceFor(prompts: { ageMs: number; isTaken: boolean; isStuck: boolean }[]): string {
  if (prompts.some(({ isStuck }) => isStuck)) {
    return "One of them shows no sign of life any more. Restart Epic Handshake Bridge from the status bar if the next `wat321_bridge()` still says so. Do not re-issue the same prompt, since that would queue a duplicate.";
  }
  if (prompts.every(({ isTaken, ageMs }) => !isTaken && ageMs > UNNOTICED_MS)) {
    return "No VS Code window has taken these yet. The bridge runs inside VS Code, so this workspace has to be open there with Epic Handshake enabled. Tell the user that. A prompt left waiting more than five minutes before then is answered as abandoned, not run.";
  }
  return "Report this to the user as a wait, not a failure. Call `wat321_bridge()` again when the user asks for the reply. Do not re-issue the same prompt, since that would queue a duplicate dispatch.";
}
