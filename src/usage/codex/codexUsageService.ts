import { objectIn, readJsonObject, textIn } from "../../engine/json";
import { CODEX_AUTH_PATH, CODEX_HOME_DIR } from "../../shared/providers/codex/codexHome";
import { UsageServiceBase } from "../service/usageServiceBase";
import { parseCodexUsage, type CodexUsage } from "./codexUsage";

/** Asks OpenAI for the account's usage, with the sign-in of Codex. */
export class CodexUsageService extends UsageServiceBase<CodexUsage> {
  constructor() {
    super({ provider: "codex", homeDir: CODEX_HOME_DIR, endpointUrl: "https://chatgpt.com/backend-api/wham/usage" });
  }

  protected authHeaders(): Record<string, string> | null {
    const signIn = objectIn(readJsonObject(CODEX_AUTH_PATH), "tokens");
    const token = textIn(signIn, "access_token");
    if (token === null) return null;
    const account = textIn(signIn, "account_id");
    return {
      Authorization: `Bearer ${token}`,
      "User-Agent": "codex-cli",
      ...(account === null ? {} : { "ChatGPT-Account-Id": account }),
    };
  }

  protected parsePayload(data: unknown): CodexUsage | null {
    return parseCodexUsage(data);
  }
}
