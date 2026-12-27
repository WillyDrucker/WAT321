import { SQUARE_GREEN } from "../../shared/ui/emojiSquares";
import { CODEX_BRAND_GREEN } from "../../shared/ui/hexColors";
import type { UsageBrand } from "../widget/usageBrand";

/** ChatGPT's own page turns yellow with 40 percent left, and red with 25. */
export const CODEX: UsageBrand = {
  key: "codex",
  name: "Codex",
  icon: "$(openai)",
  square: SQUARE_GREEN,
  barColor: CODEX_BRAND_GREEN,
  yellowFromPct: 60,
  redFromPct: 75,
};

/** OpenAI's plans by the id it sends. */
const PLAN_NAMES = new Map([
  ["free", "Free"],
  ["go", "Go"],
  ["plus", "Plus"],
  ["pro", "Pro"],
  ["team", "Team"],
  ["business", "Business"],
  ["enterprise", "Enterprise"],
  ["edu", "Edu"],
  ["education", "Education"],
]);

/** One that isn't listed shows as it is. */
export function codexPlanName(plan: string): string {
  return PLAN_NAMES.get(plan) ?? plan;
}
