import { join } from "node:path";
import type { BridgeTarget } from "../bridgeTypes";
import { bridgeStateDir, EPIC_HANDSHAKE_DIR } from "../wat321Paths";
import { workspaceHash } from "../workspaceHash";

/**
 * Mailbox directories for every backend. Codex uses the Epic Handshake
 * mailbox, partitioned by workspace hash: prompts in
 * `<EPIC_HANDSHAKE_DIR>/inbox/codex/<wsHash>/`, replies in
 * `.../inbox/claude/<wsHash>/`, delivered replies in
 * `.../sent/claude/<wsHash>/`. OpenCode and local use the per-client
 * bridge folder: `<bridgeStateDir>/{dispatch,inbox,sent}/<target>/`.
 * `WAT321_EPIC_HANDSHAKE/epicHandshakePaths.ts` and the MCP runtime's
 * `epicHandshakePaths.mjs` carry the same Codex layout, which cannot
 * move without orphaning the envelopes existing installs hold.
 */

const INBOX_CODEX_ROOT = join(EPIC_HANDSHAKE_DIR, "inbox", "codex");
const INBOX_CLAUDE_ROOT = join(EPIC_HANDSHAKE_DIR, "inbox", "claude");
const SENT_CLAUDE_ROOT = join(EPIC_HANDSHAKE_DIR, "sent", "claude");

function ehInboxCodexDir(wsHash: string): string {
  return join(INBOX_CODEX_ROOT, wsHash);
}
function ehInboxClaudeDir(wsHash: string): string {
  return join(INBOX_CLAUDE_ROOT, wsHash);
}
function ehSentClaudeDir(wsHash: string): string {
  return join(SENT_CLAUDE_ROOT, wsHash);
}

/** Where a target's prompts wait for its dispatcher. */
export function outboundDir(
  target: BridgeTarget,
  workspacePath: string | null
): string {
  if (target === "codex") {
    return ehInboxCodexDir(workspacePath ? workspaceHash(workspacePath) : "default");
  }
  return join(bridgeStateDir(), "dispatch", target);
}

export function inboundDir(
  target: BridgeTarget,
  workspacePath: string | null
): string {
  if (target === "codex") {
    return ehInboxClaudeDir(workspacePath ? workspaceHash(workspacePath) : "default");
  }
  return join(bridgeStateDir(), "inbox", target);
}

export function sentDir(
  target: BridgeTarget,
  workspacePath: string | null
): string {
  if (target === "codex") {
    return ehSentClaudeDir(workspacePath ? workspaceHash(workspacePath) : "default");
  }
  return join(bridgeStateDir(), "sent", target);
}

/** Every directory a reply for the workspace can land in. */
export function allInboundDirs(workspacePath: string | null): {
  target: BridgeTarget;
  dir: string;
}[] {
  return [
    { target: "codex", dir: inboundDir("codex", workspacePath) },
    { target: "opencode", dir: inboundDir("opencode", workspacePath) },
    { target: "local", dir: inboundDir("local", workspacePath) },
  ];
}
