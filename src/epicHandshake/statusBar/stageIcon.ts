import type { BridgeStage } from "../../engine/bridgeTypes";

const NUMBERS: Record<BridgeStage, string> = {
  dispatched: "$(wat321-square-one)",
  received: "$(wat321-square-two)",
  working: "$(wat321-square-three)",
  writing: "$(wat321-square-four)",
  complete: "$(wat321-square-five)",
};

/** A stage's icon, which blinks: its number, and then an arrow for the way there or back, or an empty
 * square while Codex works. */
export function stageIcon(stage: BridgeStage, isFirstHalf: boolean, returning: boolean): string {
  if (isFirstHalf) return NUMBERS[stage];
  if (stage === "dispatched" || stage === "received") return "$(wat321-square-arrow-right)";
  if (stage === "complete" || (stage === "writing" && returning)) return "$(wat321-square-arrow-left)";
  return "$(wat321-square)";
}
