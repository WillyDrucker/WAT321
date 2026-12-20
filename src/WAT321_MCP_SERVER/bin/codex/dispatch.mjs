import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { writeFileAtomic } from "../atomicWrite.mjs";
import {
  INBOX_CODEX_DIR,
  PAUSED_FLAG_PATH,
  WORKSPACE_PATH,
} from "../epicHandshakePaths.mjs";
import { errorResult, textResult } from "../mcpResults.mjs";
import { buildEnvelope } from "./envelope.mjs";
import {
  claimLateReplies,
  ensureMailboxDirs,
  scanLateReplies,
  withPreamble,
} from "./mailbox.mjs";
import { runAdaptiveWait, runSyncWait, waitBudgetMs } from "./replyWait.mjs";
import { clearWaitStatus, inFlightNudge, takeWaitStatus } from "./waitStatus.mjs";

/**
 * `wat321_ask` for Codex. The prompt is written as an envelope into
 * this workspace's Codex inbox, where the extension's dispatcher runs it
 * as a turn. A standard or adaptive call then waits for the reply here.
 * A fire-and-forget call returns at once and the reply lands in the
 * inbox for `wat321_bridge()` or the next dispatch's preamble.
 */

/** Stamped onto outbound envelopes so a log can tell which server
 * process sent one. Replies are never matched against it, since it
 * changes on every restart of this process. */
const SESSION_FP = randomUUID();

/** Write the prompt envelope and take the late replies this call will
 * deliver. `waitMode` travels in the envelope so the dispatcher applies
 * the mode this call resolved, per-call arguments included. */
function dispatchOutbound(id, prompt, waitMode) {
  const pending = scanLateReplies();
  const envelope = buildEnvelope({
    id,
    chainId: id,
    iteration: 0,
    source: "claude",
    target: "codex",
    sourceSessionFp: SESSION_FP,
    priority: "normal",
    intent: "question",
    title: "",
    workspacePath: WORKSPACE_PATH,
    replyTo: null,
    waitMode,
    body: prompt,
  });

  writeFileAtomic(join(INBOX_CODEX_DIR, `${id}.md`), envelope);
  // The late replies leave the inbox only once the prompt is on disk.
  // Had the write thrown, they would still be there for the next call.
  return claimLateReplies(pending);
}

/** What a fire-and-forget call returns: the caller hands control back,
 * does not poll, and collects the reply through `wat321_bridge()` or
 * the preamble of its next Codex dispatch. */
function fireAndForgetMessage(id) {
  return (
    `Fire-and-forget dispatch complete. The prompt was delivered to Codex and this tool returned immediately as intended - no wait was attempted, no timeout occurred, and there is nothing left for you to do for this dispatch. Dispatch id: ${id}.\n\n` +
    "What to do next:\n" +
    "1. Return control to the user right now. Do not say \"still working\", do not offer to poll, do not call this tool again for this prompt.\n" +
    "2. When the user later asks for Codex's reply (or before your next `wat321_ask` to Codex), retrieve it with `wat321_bridge()`. The reply also auto-preambles on the next `wat321_ask` to Codex, so an explicit consume is optional unless the user asks.\n" +
    "3. Never read inbox files directly with Read or cat - that desyncs the bridge and the next dispatch will inject the same reply as duplicate preamble."
  );
}

/** `waitMode` is what `resolveWaitMode` returned for this call, and
 * `signal` aborts when the caller cancels it. */
export async function handleAsk(args, waitMode, signal) {
  ensureMailboxDirs();

  const prompt = typeof args?.prompt === "string" ? args.prompt : "";
  if (prompt.trim().length === 0) {
    return errorResult("Expected a non-empty `prompt` argument for target=codex.");
  }

  // A compact is a command the caller runs, and sent as a prompt Codex
  // would only answer it. Caught here so the mistake costs no turn.
  if (/^\/?compact$/i.test(prompt.trim())) {
    return textResult(
      "Compacting the Codex session is not a prompt, so nothing was sent. Read `bridge://docs/codex/compact` and run the command it gives."
    );
  }

  if (existsSync(PAUSED_FLAG_PATH)) {
    return textResult(
      "Epic Handshake is paused. Resume from the status bar widget to dispatch new prompts."
    );
  }

  // The dispatcher runs one turn at a time, so a prompt sent while a
  // wait is in flight would only queue behind that turn. A blocking call
  // takes the workspace's wait before its prompt is written, so two
  // sessions cannot both get past this point.
  const id = randomUUID();
  if (waitMode === "fire-and-forget") {
    const busy = inFlightNudge();
    if (busy) return busy;
    const late = dispatchOutbound(id, prompt, waitMode);
    return textResult(withPreamble(late.preamble, fireAndForgetMessage(id)));
  }
  const budgetMs = waitBudgetMs(args, waitMode);
  const mode = waitMode === "adaptive" ? "adaptive" : "sync";
  const busy = takeWaitStatus(id, Math.round(budgetMs / 1000), mode);
  if (busy) return busy;
  let late;
  try {
    late = dispatchOutbound(id, prompt, waitMode);
  } catch (err) {
    clearWaitStatus(id);
    throw err;
  }
  const wait = waitMode === "adaptive" ? runAdaptiveWait : runSyncWait;
  return wait({ id, budgetMs, late, signal });
}
