import { join } from "node:path";
import { clientStateDir, WAT321_ROOT } from "../../engine/wat321Paths";
import { CLAUDE_HOME_DIR } from "../providers/claude/claudeHome";
import { readClaudeOauth } from "../providers/claude/credentials";
import { UsageServiceBase } from "../polling/usageServiceBase";
import { parseClaudeUsage } from "./claudeUsagePayload";
import type { UsageResponse } from "./claudeUsageTypes";

/**
 * Claude usage polling against the Anthropic OAuth usage endpoint,
 * authenticated with the token in `~/.claude/.credentials.json`. One
 * window at a time writes the shared cache under `WAT321_ROOT`, see
 * `UsageServiceBase`.
 */

/** The cache every window shares, a file name under `WAT321_ROOT`. */
export const CLAUDE_USAGE_CACHE_FILENAME = "claude-usage.cache.json";

export class ClaudeUsageSharedService extends UsageServiceBase<UsageResponse> {
  constructor() {
    super({
      authDir: CLAUDE_HOME_DIR,
      cacheFile: join(WAT321_ROOT, CLAUDE_USAGE_CACHE_FILENAME),
      claimFile: join(WAT321_ROOT, "claude-usage.claim"),
      endpointUrl: "https://api.anthropic.com/api/oauth/usage",
      providerKey: "claude",
      transitionLogPath: join(clientStateDir(), "claude-usage-transitions.jsonl"),
    });
  }

  protected getAuthHeaders(): Record<string, string> | null {
    const token = readClaudeOauth()?.accessToken;
    if (typeof token !== "string" || token === "") return null;
    return {
      Authorization: `Bearer ${token}`,
      "anthropic-beta": "oauth-2025-04-20",
    };
  }

  protected parseResponse(data: unknown): UsageResponse | null {
    return parseClaudeUsage(data);
  }
}
