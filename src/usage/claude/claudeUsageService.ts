import { CLAUDE_HOME_DIR } from "../../shared/providers/claude/claudeHome";
import { UsageServiceBase } from "../service/usageServiceBase";
import { parseClaudeUsage, type ClaudeUsage } from "./claudeUsage";
import { readClaudeAccessToken } from "./credentials";

/** Asks Anthropic for the account's usage, with the sign-in of Claude Code. */
export class ClaudeUsageService extends UsageServiceBase<ClaudeUsage> {
  constructor() {
    super({ provider: "claude", homeDir: CLAUDE_HOME_DIR, endpointUrl: "https://api.anthropic.com/api/oauth/usage" });
  }

  protected authHeaders(): Record<string, string> | null {
    const token = readClaudeAccessToken();
    return token === null ? null : { Authorization: `Bearer ${token}`, "anthropic-beta": "oauth-2025-04-20" };
  }

  protected parsePayload(data: unknown): ClaudeUsage | null {
    return parseClaudeUsage(data);
  }
}
