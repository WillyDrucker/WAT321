import type { BridgeWaitMode } from "../../engine/bridgeTypes";

/** What a window starts with, so Fire-and-Forget only lasts until then. */
export const START_WAIT_MODE = "adaptive";

/** The menu switches between two. A plain wait isn't one of them and goes on to Adaptive. */

export function nextWaitMode(current: BridgeWaitMode): BridgeWaitMode {
  return current === "fire-and-forget" ? "adaptive" : "fire-and-forget";
}

export const WAIT_MODE_LABELS: Record<BridgeWaitMode, string> = {
  standard: "STANDARD",
  adaptive: "ADAPTIVE",
  "fire-and-forget": "FIRE & FORGET",
};
