import type { BridgeStage } from "../../engine/bridgeTypes";

/**
 * Status-bar glyph frames for the Epic Handshake stage walk. The
 * numbered squares match the `wat321-square-{one..five}` icon font
 * registrations in package.json.
 */

function stageGlyph(stage: BridgeStage): string {
  switch (stage) {
    case "dispatched":
      return "$(wat321-square-one)";
    case "received":
      return "$(wat321-square-two)";
    case "working":
      return "$(wat321-square-three)";
    case "writing":
      return "$(wat321-square-four)";
    case "complete":
      return "$(wat321-square-five)";
  }
}

/** One frame of the stage blink. The numbered glyph alternates with a
 * second frame: the right arrow while the prompt is outbound, a blank
 * while Codex works, and the left arrow once the reply is on its way
 * back. */
export function adaptiveStageCycle(
  stage: BridgeStage,
  oneHz: boolean,
  returning: boolean
): string {
  if (oneHz) return stageGlyph(stage);
  switch (stage) {
    case "dispatched":
    case "received":
      return "$(wat321-square-arrow-right)";
    case "working":
      return "$(wat321-square)";
    case "writing":
      return returning ? "$(wat321-square-arrow-left)" : "$(wat321-square)";
    case "complete":
      return "$(wat321-square-arrow-left)";
  }
}
