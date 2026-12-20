/**
 * The replies the Codex dispatcher writes itself, when a prompt ends
 * without Codex's own answer. The caller is usually an AI that cannot
 * open the output channel, so each one says what happened and what to
 * do next.
 */

export const CANCELLED_REPLY =
  "Cancelled by user. Codex was interrupted before it replied. Work it finished before the interrupt may already be on disk.";

/** Many failures arrive after Codex's work landed on disk, with only
 * the reply lost on the way back. So the reply sends the caller to the
 * disk and the inbox first, and gates a re-issue on nothing landing.
 * history: #69, #73, #75. */
export function failedTurnReply(chainId: string, err: unknown): string {
  return (
    `Codex bridge turn ended without a reply payload (chain ${chainId}). Reason: ${reasonOf(err)}. ` +
    "Codex's underlying work may still have landed on disk - check the workspace for new files / commits / artifacts, and check `wat321_bridge()` for a late reply, before treating this as a failure. " +
    "Re-issue only if nothing landed, since re-issuing while the turn may still be running starts a parallel turn. To recover bridge state, pick Restart Epic Handshake Bridge from the status bar. " +
    "The WAT321: Epic Handshake output channel has the full error detail."
  );
}

/** An error's first line, capped, with its closing period dropped. */
function reasonOf(err: unknown): string {
  const message = err instanceof Error ? err.message : String(err);
  return message.split("\n")[0].slice(0, 300).replace(/\.+$/, "");
}

export function abandonedPromptReply(ageMs: number): string {
  const minutes = Math.round(ageMs / 60_000);
  return (
    `Abandoned. This prompt was queued ${minutes} minutes ago, before the bridge in this VS Code window started, and nothing ran it. ` +
    "It was retired instead of being run now. Send it again if it is still wanted."
  );
}
