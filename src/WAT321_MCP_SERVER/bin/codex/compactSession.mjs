#!/usr/bin/env node
// WAT321 Epic Handshake - Compact Codex Session
//
// Asks the bridge to compact this workspace's Codex session and prints
// one line with the result: exit 0 when Codex compacted it, 1 when it
// did not. The request rides the inbox a prompt rides, so the VS Code
// window runs it between turns and exactly one window answers. Claude
// runs this from its shell when the user asks for a compact, which
// leaves the MCP tool surface as it is.
//
// Usage: node compactSession.mjs <workspace-id>
// `bridge://docs/codex/compact` gives the command with the id filled in.

import { randomUUID } from "node:crypto";
import { existsSync, unlinkSync } from "node:fs";
import { join } from "node:path";

/** Longer than the dispatcher's own ceiling on a compaction, so the
 * dispatcher's answer normally arrives before this gives up. */
const WAIT_MS = 6 * 60_000;

const wsId = process.argv[2];
if (typeof wsId !== "string" || !/^[\w-]+$/.test(wsId)) {
  process.stderr.write(
    "Usage: node compactSession.mjs <workspace-id>. The exact command is in bridge://docs/codex/compact.\n"
  );
  process.exit(2);
}

// The path modules read the workspace id once, as they load, so it has
// to be in the environment before any of them is imported.
process.env.WAT321_WORKSPACE_ID = wsId;
const { writeFileAtomic } = await import("../atomicWrite.mjs");
const { INBOX_CODEX_DIR, PAUSED_FLAG_PATH, WORKSPACE_PATH } = await import(
  "../epicHandshakePaths.mjs"
);
const { buildEnvelope, COMPACT_INTENT } = await import("./envelope.mjs");
const { archiveReply, ensureMailboxDirs, findReplyEnvelope } = await import(
  "./mailbox.mjs"
);
const { POLL_INTERVAL_MS } = await import("./waitTimings.mjs");

function finish(line, exitCode) {
  process.stdout.write(`${line}\n`);
  process.exit(exitCode);
}

ensureMailboxDirs();
if (existsSync(PAUSED_FLAG_PATH)) {
  finish(
    "Epic Handshake is paused, so nothing was compacted. Resume it from the status bar widget first.",
    1
  );
}

const id = randomUUID();
const requestPath = join(INBOX_CODEX_DIR, `${id}.md`);
writeFileAtomic(
  requestPath,
  buildEnvelope({
    id,
    chainId: id,
    iteration: 0,
    source: "claude",
    target: "codex",
    sourceSessionFp: randomUUID(),
    priority: "normal",
    intent: COMPACT_INTENT,
    title: "",
    workspacePath: WORKSPACE_PATH,
    replyTo: null,
    body: "Compact this session.",
  })
);

const deadline = Date.now() + WAIT_MS;
while (Date.now() < deadline) {
  const reply = findReplyEnvelope(id);
  if (reply !== null) {
    archiveReply(reply);
    finish(reply.body, reply.fields.intent === "blocker" ? 1 : 0);
  }
  await new Promise((resolve) => setTimeout(resolve, POLL_INTERVAL_MS));
}

// No answer. A request no window has claimed is withdrawn, so it cannot
// fire later, when a window opens and finds it waiting.
const minutes = WAIT_MS / 60_000;
if (existsSync(requestPath) && !existsSync(`${requestPath}.claim`)) {
  try {
    unlinkSync(requestPath);
  } catch {
    // best-effort
  }
  finish(
    `The bridge did not get to the request within ${minutes} minutes, so nothing was compacted. Either Codex is still busy with a turn, or this workspace is not open in VS Code with Epic Handshake enabled.`,
    1
  );
}
finish(
  `Codex was still compacting after ${minutes} minutes. Its result will land in the bridge inbox, so check \`wat321_bridge()\` instead of compacting again.`,
  1
);
