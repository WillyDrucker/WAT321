import { errorText } from "../../engine/errorText";
/**
 * What a failed turn calls for. FRICTION: Codex only gives a sentence and no code, so its words decide.
 * They're matched closely, or a missing model would cost a good session.
 */

export class UserCancelError extends Error {
  constructor() {
    super("cancelled by user");
    this.name = "UserCancelError";
  }
}

/** A lost session is replaced, a full one compacted, and everything else goes back to who asked. */
type FailureClass = "cancelled" | "rotate" | "compact" | "surface";

const THREAD_GONE_PHRASES = ["thread not found", "no rollout found for thread id"];
const CONTEXT_FULL_PHRASES = ["contextwindowexceeded", "context window"];

export function classifyFailure(err: unknown): FailureClass {
  if (err instanceof UserCancelError) return "cancelled";
  const msg = errorText(err).toLowerCase();
  if (THREAD_GONE_PHRASES.some((phrase) => msg.includes(phrase))) return "rotate";
  if (CONTEXT_FULL_PHRASES.some((phrase) => msg.includes(phrase))) return "compact";
  return "surface";
}
