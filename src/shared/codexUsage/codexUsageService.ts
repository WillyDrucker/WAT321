import { readFileSync } from "node:fs";
import { join } from "node:path";
import { clientStateDir, WAT321_ROOT } from "../../engine/wat321Paths";
import { UsageServiceBase } from "../polling/usageServiceBase";
import { CODEX_AUTH_PATH, CODEX_HOME_DIR } from "../providers/codex/codexHome";
import { parseCodexUsage } from "./codexUsagePayload";
import type { CodexUsageResponse } from "./codexUsageTypes";

/**
 * Codex usage polling against the ChatGPT backend's rate-limit
 * endpoint, authenticated with the OAuth token in `~/.codex/auth.json`.
 * One window at a time writes the shared cache under `WAT321_ROOT`,
 * see `UsageServiceBase`.
 */

/** The cache every window shares, a file name under `WAT321_ROOT`. */
export const CODEX_USAGE_CACHE_FILENAME = "codex-usage.cache.json";

interface CodexAuth {
  tokens?: {
    access_token?: string;
    account_id?: string;
  };
}

export class CodexUsageSharedService extends UsageServiceBase<CodexUsageResponse> {
  constructor() {
    super({
      authDir: CODEX_HOME_DIR,
      cacheFile: join(WAT321_ROOT, CODEX_USAGE_CACHE_FILENAME),
      claimFile: join(WAT321_ROOT, "codex-usage.claim"),
      endpointUrl: "https://chatgpt.com/backend-api/wham/usage",
      providerKey: "codex",
      transitionLogPath: join(clientStateDir(), "codex-usage-transitions.jsonl"),
    });
  }

  protected getAuthHeaders(): Record<string, string> | null {
    try {
      const auth: CodexAuth = JSON.parse(readFileSync(CODEX_AUTH_PATH, "utf8"));
      const token = auth?.tokens?.access_token;
      if (!token) return null;
      const headers: Record<string, string> = {
        Authorization: `Bearer ${token}`,
        "User-Agent": "codex-cli",
      };
      if (auth?.tokens?.account_id) {
        headers["ChatGPT-Account-Id"] = auth.tokens.account_id;
      }
      return headers;
    } catch {
      return null;
    }
  }

  protected parseResponse(data: unknown): CodexUsageResponse | null {
    return parseCodexUsage(data);
  }
}
