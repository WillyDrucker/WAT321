import type { BridgeWaitMode } from "../engine/bridgeTypes";
import { numberIn, type JsonObject } from "../engine/json";
import { pickedWaitMode } from "../shared/bridge/bridgeFlags";
import { WORKSPACE_ID } from "./workspace";

/** How a call waits, and for how long. */

const USUAL_SEC = 120;
/** So a slip such as 0 isn't over before it began. */
const LEAST_SEC = 5;
/** A timer in Node can't run for longer than 24 days, and then ends at once. */
const MOST_SEC = 24 * 60 * 60;

export function timeLimitMs(args: JsonObject, usualSec = USUAL_SEC): number {
  return Math.min(Math.max(numberIn(args, "timeout_sec") ?? usualSec, LEAST_SEC), MOST_SEC) * 1000;
}

/** What the call asks for comes before what the user picked. A no to either one is a yes to a plain wait.
 * Null when it asks for both. */
export function waitModeOf({ fire_and_forget: detached, adaptive }: JsonObject): BridgeWaitMode | null {
  if (detached === true) return adaptive === true ? null : "fire-and-forget";
  if (adaptive === true) return "adaptive";
  return detached === false || adaptive === false ? "standard" : pickedWaitMode(WORKSPACE_ID);
}
