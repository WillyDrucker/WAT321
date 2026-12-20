/**
 * What a failed Codex turn calls for. Codex reports a failure as a
 * free-form message with no stable code, so the match is on its wording,
 * and a thread counts as gone only on the phrases Codex itself uses. A
 * broader match would rotate a healthy session over a missing model.
 */

/** What a turn or a compaction rejects with once the user's cancel is
 * taken. An intended stop, never a thread failure. */
export class UserCancelError extends Error {
  constructor() {
    super("cancelled by user");
    this.name = "UserCancelError";
  }
}

/** `rotate` replaces a thread that is gone with a fresh session,
 * `compact` summarizes a full context window and retries on the same
 * thread, `cancelled` is the user's own stop, and `surface` hands
 * everything else back to the caller. */
type FailureClass = "cancelled" | "rotate" | "compact" | "surface";

/** Codex's wording for a thread it cannot load and for one whose
 * rollout file is missing. */
const THREAD_GONE_PHRASES = ["thread not found", "no rollout found for thread id"];
const CONTEXT_FULL_PHRASES = ["contextwindowexceeded", "context window"];

export function classifyFailure(err: unknown): FailureClass {
  if (err instanceof UserCancelError) return "cancelled";
  const msg = (err instanceof Error ? err.message : String(err)).toLowerCase();
  if (THREAD_GONE_PHRASES.some((phrase) => msg.includes(phrase))) return "rotate";
  if (CONTEXT_FULL_PHRASES.some((phrase) => msg.includes(phrase))) return "compact";
  return "surface";
}
