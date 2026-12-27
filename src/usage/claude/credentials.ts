import { type JsonObject, objectIn, readJsonObject, textIn } from "../../engine/json";
import { CLAUDE_CREDENTIALS_PATH } from "../../shared/providers/claude/claudeHome";

/** The tier of Anthropic's Ultra plan. FRICTION: a sign-in from before the plan had that name still says
 * "max" with a `max_20x` tier. */
const ULTRA_TIER = /max_20x|ultra/i;

function readSignIn(): JsonObject | null {
  return objectIn(readJsonObject(CLAUDE_CREDENTIALS_PATH), "claudeAiOauth");
}

export function readClaudeAccessToken(): string | null {
  return textIn(readSignIn(), "accessToken");
}

/** The account's plan in lower case, such as "pro", or null when the sign-in names none. */
export function readClaudePlan(): string | null {
  const signIn = readSignIn();
  if (ULTRA_TIER.test(textIn(signIn, "rateLimitTier") ?? "")) return "ultra";
  return textIn(signIn, "subscriptionType")?.toLowerCase() ?? null;
}
