import { drainCodexReplies, inFlightCodexSummary } from "./codex/inboxDrain.mjs";
import { errorResult, textResult } from "./mcpResults.mjs";
import {
  drainNonCodexReplies,
  inFlightNonCodexSummary,
} from "./nonCodexMailbox.mjs";

/**
 * `wat321_bridge`: drain every inbox into one response. Only what was
 * drained is returned, since a "no pending replies" line stapled to a
 * reply from another inbox reads as a partial failure. With nothing to
 * drain, the response says what is still in flight instead.
 */

/** Dispatches left unclaimed this long have no window working on them. */
const UNCLAIMED_NOTICE_SEC = 30;

export function dispatchBridgeDrain(args) {
  // `action` is not in the schema. A caller that still passes the old
  // "consume" drains as usual, and anything else is refused, so an
  // invented "status" or "restart" does not empty the inbox.
  const action = args?.action;
  const drainAsked =
    action === undefined ||
    action === null ||
    (typeof action === "string" && action.trim() === "consume");
  if (!drainAsked) {
    return errorResult(
      `wat321_bridge: unknown action '${String(action)}'. The tool drains the inbox - omit \`action\` entirely. No action was taken and nothing was consumed.`
    );
  }

  const replyId =
    typeof args?.reply_id === "string" && args.reply_id.trim().length > 0
      ? args.reply_id.trim()
      : null;

  // Every inbox is drained, enabled or not. A reply already on disk is
  // the caller's to read even after its backend was turned off.
  const drains = [drainCodexReplies(replyId), drainNonCodexReplies(replyId)];

  const sections = drains.map((d) => d.text).filter((text) => text.length > 0);
  if (sections.length > 0) return textResult(sections.join("\n\n---\n\n"));

  const pendingIds = drains.flatMap((d) => d.pendingIds);
  if (replyId !== null && pendingIds.length > 0) {
    return errorResult(
      `No reply matching id '${replyId}' in the bridge inbox. Pending ids: ${pendingIds.join(", ")}.`
    );
  }
  return inFlightEmptyState();
}

/** What to say when nothing was drained: the dispatches still in flight
 * on this workspace, so the caller reports a wait instead of guessing. */
function inFlightEmptyState() {
  const nonCodex = inFlightNonCodexSummary();
  const codex = inFlightCodexSummary();
  const total = nonCodex.length + codex.length;
  if (total === 0) {
    return textResult(
      "No pending replies in the bridge inbox, and no in-flight fire-and-forget dispatches detected. Nothing to wait on - if the user expected a reply, the dispatch may have never been queued (re-issue) or it already drained on a previous `wat321_bridge()` call."
    );
  }
  const codexLines = codex.map((e) => {
    const stagePart = e.stage ? `, stage=${e.stage}` : "";
    const stalePart =
      e.kind === "stuck" && e.staleSec !== null
        ? ` - heartbeat stale ${e.staleSec}s, may be wedged`
        : "";
    const kindLabel = e.kind === "stuck" ? "appears stuck" : e.kind;
    return `  - codex (${kindLabel}, ${e.ageSec}s old${stagePart}, id=${e.id})${stalePart}`;
  });
  const nonCodexLines = nonCodex.map((d) => {
    const aliasPart = d.alias ? ` to ${d.alias}` : "";
    const previewPart = d.promptPreview ? ` "${d.promptPreview}"` : "";
    return `  - ${d.target}${aliasPart} (${d.ageSec}s ago, id=${d.id})${previewPart}`;
  });
  return textResult(
    `No replies have landed yet. ${total} dispatch${total === 1 ? " is" : "es are"} still in flight:\n\n${[...codexLines, ...nonCodexLines].join("\n")}\n\n${inFlightAdvice(codex, nonCodex)}`
  );
}

function inFlightAdvice(codex, nonCodex) {
  if (codex.some((e) => e.kind === "stuck")) {
    return "A Codex heartbeat is stale (may be wedged). Restart Epic Handshake Bridge from the status bar if the next `wat321_bridge()` still reports stuck. Do not re-issue the same prompt, since that would queue a duplicate.";
  }
  const unclaimed =
    nonCodex.length === 0 &&
    codex.every((e) => e.kind === "queued" && e.ageSec > UNCLAIMED_NOTICE_SEC);
  if (unclaimed) {
    return "No VS Code window has taken these yet. The bridge runs inside VS Code, so this workspace has to be open there with Epic Handshake enabled. Tell the user that. A prompt left waiting more than five minutes before then is answered as abandoned, not run.";
  }
  return "Report this to the user as a wait, not a failure - the extension-side dispatcher is running. Call `wat321_bridge()` again when the user asks for the reply. Do not re-issue the same prompt, since that would queue a duplicate dispatch.";
}
