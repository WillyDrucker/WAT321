import type { ProviderKey } from "../../engine/contracts";
import { isJsonObject, objectIn, textIn } from "../../engine/json";
import { httpGetJson } from "./httpClient";

/** The provider's public status page. While a rate limit lasts, it can say that the trouble is on their side.
 * Nobody has to be signed in for it. */

const INDICATORS = ["none", "minor", "major", "critical", "maintenance"] as const;

interface IncidentStatus {
  /** How bad it is. With "none" all is well. */
  indicator: (typeof INDICATORS)[number];
  description: string;
}

const STATUS_PAGES: Readonly<Record<ProviderKey, { owner: string; url: string }>> = {
  claude: { owner: "Anthropic", url: "https://status.claude.com/api/v2/status.json" },
  codex: { owner: "OpenAI", url: "https://status.openai.com/api/v2/status.json" },
};

const READ_EVERY_MS = 300_000;
/** The incident in an older answer may be over. */
const SHOWN_FOR_MS = 3 * READ_EVERY_MS;
const TIMEOUT_MS = 5_000;

const triedAt = new Map<ProviderKey, number>();
const lastAnswer = new Map<ProviderKey, { status: IncidentStatus; readAt: number }>();

/** Who runs the page. */
export function getProviderOwner(provider: ProviderKey): string {
  return STATUS_PAGES[provider].owner;
}

/** What the page said last, or null when that's too long ago. */
export function getIncidentStatus(provider: ProviderKey): IncidentStatus | null {
  const answer = lastAnswer.get(provider);
  return answer !== undefined && Date.now() - answer.readAt <= SHOWN_FOR_MS ? answer.status : null;
}

/** Reads the page now and then, however often it's called. A failure stays silent. */
export function refreshIncidentStatus(provider: ProviderKey): void {
  if (Date.now() - (triedAt.get(provider) ?? 0) < READ_EVERY_MS) return;
  triedAt.set(provider, Date.now());
  httpGetJson({ url: STATUS_PAGES[provider].url, timeoutMs: TIMEOUT_MS }).then(
    (answer) => {
      const status = isJsonObject(answer) ? objectIn(answer, "status") : null;
      const indicator = INDICATORS.find((known) => known === status?.indicator);
      const description = textIn(status, "description");
      if (indicator === undefined || description === null) return;
      lastAnswer.set(provider, { status: { indicator, description }, readAt: Date.now() });
    },
    () => undefined
  );
}
