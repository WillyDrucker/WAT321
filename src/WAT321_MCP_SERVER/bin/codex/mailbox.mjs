import { existsSync, readdirSync, readFileSync, renameSync, statSync } from "node:fs";
import { join } from "node:path";
import {
  INBOX_CLAUDE_DIR,
  INBOX_CODEX_DIR,
  SENT_CLAUDE_DIR,
} from "../epicHandshakePaths.mjs";
import { parseEnvelope } from "../envelopeText.mjs";
import { textResult } from "../mcpResults.mjs";
import { ensureDir } from "../wat321Paths.mjs";
import { readReplyHold } from "./waitStatus.mjs";

/**
 * This workspace's Codex mailbox: `inbox/claude` where replies land,
 * `inbox/codex` where the extension's dispatcher takes prompts, and
 * `sent/claude` where delivered replies go. The workspace folder is the
 * only inbound filter, and a reply is matched on `reply_to` or
 * `chain_id`, never on `source_session_fp`, which changes whenever this
 * process restarts and would strand a reply already on its way.
 */

export function ensureMailboxDirs() {
  for (const dir of [INBOX_CLAUDE_DIR, INBOX_CODEX_DIR, SENT_CLAUDE_DIR]) {
    ensureDir(dir);
  }
}

function listInboxFiles() {
  try {
    return readdirSync(INBOX_CLAUDE_DIR).filter((f) => f.endsWith(".md"));
  } catch {
    return [];
  }
}

function readEnvelopeFile(path) {
  try {
    return parseEnvelope(readFileSync(path, "utf8"));
  } catch {
    return null;
  }
}

/** The replies in `inbox/claude` that no wait in flight is about to
 * take, read without moving anything. `dispatchId` is the id of the
 * prompt a reply answers. */
export function scanLateReplies() {
  const out = [];
  const isHeld = readReplyHold();
  for (const f of listInboxFiles()) {
    const p = join(INBOX_CLAUDE_DIR, f);
    const parsed = readEnvelopeFile(p);
    if (!parsed) continue;
    const dispatchId = parsed.fields.reply_to ?? parsed.fields.chain_id ?? null;
    if (isHeld(dispatchId, mtimeOf(p))) continue;
    out.push({
      filename: f,
      sourcePath: p,
      body: parsed.body,
      createdAt: parsed.fields.created_at,
      dispatchId,
    });
  }
  return out;
}

function mtimeOf(path) {
  try {
    return statSync(path).mtimeMs;
  } catch {
    return 0;
  }
}

/** Take late replies out of the inbox to deliver with a new dispatch:
 * the preamble text, plus the files this call moved. The caller scans
 * first and claims only once its prompt is on disk, so a failed write
 * strands nothing. */
export function claimLateReplies(found) {
  const taken = consumeLateReplyFiles(found);
  return {
    preamble: taken.length > 0 ? formatReplies(taken, "Late reply") : "",
    found: taken,
  };
}

/** One block per reply, each under a header naming its place in the
 * batch, the dispatch it answers, and when Codex sent it. */
export function formatReplies(replies, label) {
  return replies
    .map((r, i) => {
      const dispatch = r.dispatchId ? `, dispatch ${r.dispatchId}` : "";
      return `[${label} ${i + 1}/${replies.length} from Codex${dispatch}, originally sent ${r.createdAt || "earlier"}]\n${r.body}`;
    })
    .join("\n\n---\n\n");
}

/** Moves a reply file into `sent/`: "moved", "left" when the move failed
 * with the file still in the inbox, or "gone" when another reader took it
 * first. Constraint: a reply left behind is delivered all the same, so a
 * later scan can deliver it again. */
function takeReplyFile(filename) {
  const sourcePath = join(INBOX_CLAUDE_DIR, filename);
  try {
    renameSync(sourcePath, join(SENT_CLAUDE_DIR, filename));
    return "moved";
  } catch {
    return existsSync(sourcePath) ? "left" : "gone";
  }
}

/** Move late-reply source files to `sent/`, and return the replies that
 * are this caller's to deliver, each marked with whether this call moved
 * it. A reply another session took first is left out, so two sessions
 * never both hand it over. */
export function consumeLateReplyFiles(found) {
  const taken = [];
  for (const r of found) {
    const outcome = takeReplyFile(r.filename);
    if (outcome !== "gone") taken.push({ ...r, moved: outcome === "moved" });
  }
  return taken;
}

/** Put late replies back in the inbox when the call that took them
 * was cancelled before it could deliver them. Only the files this call
 * moved go back, never one another reader archived. Best-effort. */
export function restoreLateReplyFiles(found) {
  for (const r of found) {
    if (!r.moved) continue;
    try {
      renameSync(join(SENT_CLAUDE_DIR, r.filename), r.sourcePath);
    } catch {
      // best-effort
    }
  }
}

/** The reply envelope for a dispatched prompt id, matched on
 * `reply_to` / `chain_id` only. */
export function findReplyEnvelope(promptId) {
  for (const f of listInboxFiles()) {
    const parsed = readEnvelopeFile(join(INBOX_CLAUDE_DIR, f));
    if (!parsed) continue;
    if (
      parsed.fields.reply_to !== promptId &&
      parsed.fields.chain_id !== promptId
    ) {
      continue;
    }
    return { filename: f, body: parsed.body, fields: parsed.fields };
  }
  return null;
}

export function withPreamble(latePreamble, body) {
  return latePreamble ? `${latePreamble}\n\n---\n\n${body}` : body;
}

/** Move a delivered reply to `sent/`, so no later scan reads it as a
 * late reply. Best-effort. */
export function archiveReply(replyMatch) {
  try {
    renameSync(
      join(INBOX_CLAUDE_DIR, replyMatch.filename),
      join(SENT_CLAUDE_DIR, replyMatch.filename)
    );
  } catch {
    // best-effort
  }
}

/** Take a waited reply out of the inbox and return its body under any
 * late-reply preamble. One another reader took first is that reader's,
 * and the caller is told where it went. */
export function consumeReplyAndFormat(replyMatch, latePreamble) {
  const body =
    takeReplyFile(replyMatch.filename) === "gone"
      ? "Codex answered, but another reader took the reply from the bridge inbox before this wait could deliver it: a `wat321_bridge()` call in another session or the status bar's late-reply picker."
      : replyMatch.body;
  return textResult(withPreamble(latePreamble, body));
}

/** Backs `bridge://inbox/codex`. A read-only peek: nothing moves. */
export async function listInboxResource() {
  ensureMailboxDirs();
  const found = scanLateReplies();
  return {
    pending: found.map((r) => ({
      filename: r.filename,
      createdAt: r.createdAt,
      body: r.body,
    })),
    note:
      found.length > 0
        ? "Late replies are queued. Retrieve them with `wat321_bridge()` (drains the inbox and returns the bodies), or they auto-include as a preamble on the next Codex dispatch."
        : "Inbox is empty.",
  };
}
