import { SQUARE_BLUE } from "../../shared/ui/emojiSquares";
import { CLAUDE_BAR_BLUE } from "../../shared/ui/hexColors";
import type { UsageBrand } from "../widget/usageBrand";

/** Both percents fall on the edge of a cell, with 5 cells and with 10. */
export const CLAUDE: UsageBrand = {
  key: "claude",
  name: "Claude",
  icon: "$(claude)",
  square: SQUARE_BLUE,
  barColor: CLAUDE_BAR_BLUE,
  yellowFromPct: 70,
  redFromPct: 85,
};

/** Anthropic's plans by the id Claude Code writes down. */
const PLAN_NAMES = new Map([
  ["free", "Free"],
  ["pro", "Pro"],
  ["max", "Max"],
  ["ultra", "Ultra"],
  ["team", "Team"],
  ["enterprise", "Enterprise"],
]);

/** One that isn't listed shows as it is. */
export function claudePlanName(plan: string | null): string {
  return plan === null ? "" : (PLAN_NAMES.get(plan) ?? plan);
}
