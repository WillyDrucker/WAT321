import { existsSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { INBOX_CODEX_DIR, WORKSPACE_HASH } from "../epicHandshakePaths.mjs";
import { listCodexTurnHeartbeats } from "../turnHeartbeat.mjs";
import {
  consumeLateReplyFiles,
  ensureMailboxDirs,
  formatReplies,
  scanLateReplies,
} from "./mailbox.mjs";
import { ADAPTIVE_STALE_MS } from "./waitTimings.mjs";

/**
 * The Codex half of `wat321_bridge`: drain the late replies waiting in
 * this workspace's mailbox, and summarize what is still in flight for
 * the combined drain to show when nothing has landed yet.
 */

/** Drain every late reply, or only the one `replyId` names, by its own
 * id or by the id of the dispatch it answers. Returns the formatted
 * text, empty when nothing was drained, and then `pendingIds` lists the
 * replies that stayed behind. */
export function drainCodexReplies(replyId) {
  ensureMailboxDirs();
  const pending = scanLateReplies();
  const idOf = (reply) => reply.filename.replace(/\.md$/, "");
  const matched =
    replyId === null
      ? pending
      : pending.filter((r) => idOf(r) === replyId || r.dispatchId === replyId);
  if (matched.length === 0) return { text: "", pendingIds: pending.map(idOf) };

  // Only what this call moved out of the inbox is returned.
  const taken = consumeLateReplyFiles(matched);
  return { text: taken.length > 0 ? formatReplies(taken, "Reply") : "", pendingIds: [] };
}

/** Prompts still in this workspace's Codex inbox, with their age from
 * the file's modified time. A claim file marks one a window has taken. */
function queuedPromptEntries() {
  const entries = [];
  try {
    if (!existsSync(INBOX_CODEX_DIR)) return entries;
    for (const file of readdirSync(INBOX_CODEX_DIR).filter((f) => f.endsWith(".md"))) {
      const path = join(INBOX_CODEX_DIR, file);
      let mtimeMs = 0;
      try {
        mtimeMs = statSync(path).mtimeMs;
      } catch {
        continue;
      }
      entries.push({
        kind: existsSync(`${path}.claim`) ? "claimed" : "queued",
        id: file.replace(/\.md$/, ""),
        stage: null,
        ageSec: Math.max(0, Math.floor((Date.now() - mtimeMs) / 1000)),
        staleSec: null,
      });
    }
  } catch {
    // best-effort
  }
  return entries;
}

/** Codex turns with a heartbeat on this workspace. One whose heartbeat
 * is older than the stale window reads as stuck, else as working. */
function heartbeatEntries() {
  const entries = [];
  for (const beat of listCodexTurnHeartbeats(WORKSPACE_HASH)) {
    const id = typeof beat.dispatchId === "string" ? beat.dispatchId : null;
    if (id === null) continue;
    const lastProgressAt =
      typeof beat.lastProgressAt === "number" ? beat.lastProgressAt : null;
    const staleSec =
      lastProgressAt === null
        ? null
        : Math.max(0, Math.floor((Date.now() - lastProgressAt) / 1000));
    const turnStartedAt =
      typeof beat.turnStartedAt === "number" ? beat.turnStartedAt : null;
    const ageSec =
      turnStartedAt === null
        ? 0
        : Math.max(0, Math.floor((Date.now() - turnStartedAt) / 1000));
    const isStale = staleSec !== null && staleSec * 1000 > ADAPTIVE_STALE_MS;
    entries.push({
      kind: isStale ? "stuck" : "working",
      id,
      stage: typeof beat.stage === "string" ? beat.stage : null,
      ageSec,
      staleSec,
    });
  }
  return entries;
}

/** One entry per Codex dispatch still in flight on this workspace,
 * oldest first. A heartbeat replaces the queued entry for the same id,
 * since it carries the stage. */
export function inFlightCodexSummary() {
  const entries = queuedPromptEntries();
  for (const beat of heartbeatEntries()) {
    const dupeIdx = entries.findIndex((e) => e.id === beat.id);
    if (dupeIdx >= 0) entries.splice(dupeIdx, 1);
    entries.push(beat);
  }
  entries.sort((a, b) => b.ageSec - a.ageSec);
  return entries;
}
