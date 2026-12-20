import { existsSync } from "node:fs";
import { ADAPTIVE_FLAG_PATH, FIRE_AND_FORGET_FLAG_PATH } from "./epicHandshakePaths.mjs";

/**
 * The wait mode of one `wat321_ask`, resolved the same way for every
 * target and named as the envelope's `wait_mode` names it: "standard",
 * "adaptive", or "fire-and-forget". The sticky mode is the per-workspace
 * flag file the status bar toggle writes.
 */

/** `{ mode }`, or `{ error }` when the call asks for both modes. A
 * per-call `true` wins. A per-call `false` on either flag sets the
 * sticky mode aside for this call, which then runs as a plain wait.
 * Otherwise the sticky flag decides, fire-and-forget first. */
export function resolveWaitMode(args) {
  const fireAndForget = args?.fire_and_forget;
  const adaptive = args?.adaptive;
  if (fireAndForget === true && adaptive === true) {
    return {
      error:
        "fire_and_forget and adaptive are mutually exclusive. Pass one or the other, never both.",
    };
  }
  if (fireAndForget === true) return { mode: "fire-and-forget" };
  if (adaptive === true) return { mode: "adaptive" };
  if (fireAndForget === false || adaptive === false) return { mode: "standard" };
  if (existsSync(FIRE_AND_FORGET_FLAG_PATH)) return { mode: "fire-and-forget" };
  if (existsSync(ADAPTIVE_FLAG_PATH)) return { mode: "adaptive" };
  return { mode: "standard" };
}
