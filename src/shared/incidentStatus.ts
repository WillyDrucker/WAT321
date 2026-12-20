import type { ProviderKey } from "../engine/contracts";
import { httpGetJson } from "./polling/httpClient";

/**
 * Each provider's public status page (Statuspage.io JSON), read so a
 * throttled usage tooltip can say whether the cause is upstream. At most
 * one unauthenticated GET per provider per TTL, good or failed, held in
 * memory for this window only. A failed read is silent, and the last
 * good answer shows until it is too old to describe the page.
 */

const STATUS_INDICATORS = ["none", "minor", "major", "critical", "maintenance"] as const;
type StatusIndicator = (typeof STATUS_INDICATORS)[number];

interface StatusSummary {
  indicator: StatusIndicator;
  description: string;
}

const STATUS_URLS: Readonly<Record<ProviderKey, string>> = {
  claude: "https://status.claude.com/api/v2/status.json",
  codex: "https://status.openai.com/api/v2/status.json",
};

/** The company a status line names. Codex is OpenAI's product, so the
 * line reads "OpenAI status", as the status page itself does. */
const PROVIDER_OWNER: Readonly<Record<ProviderKey, string>> = {
  claude: "Anthropic",
  codex: "OpenAI",
};

/** How long after any read, good or failed, the next one may start.
 * Incidents rarely change faster than every few minutes. */
const CACHE_TTL_MS = 300_000;

/** How long a good read is shown. Past this, with every read since
 * failed, the incident it names may be over, so it is left out. */
const SHOWN_MAX_AGE_MS = 3 * CACHE_TTL_MS;

/** The payload is tiny and served from a CDN, so a slow answer is
 * given up on and not waited out. */
const STATUS_FETCH_TIMEOUT_MS = 5_000;

const cache = new Map<ProviderKey, { summary: StatusSummary; fetchedAt: number }>();
const attemptedAt = new Map<ProviderKey, number>();
const inFlight = new Set<ProviderKey>();

/** The last good status read while it is recent enough to show, else
 * null. An indicator of "none" means all systems operational, which
 * callers leave unsaid. */
export function getIncidentStatus(provider: ProviderKey): StatusSummary | null {
  const cached = cache.get(provider);
  if (!cached || Date.now() - cached.fetchedAt > SHOWN_MAX_AGE_MS) return null;
  return cached.summary;
}

/** Starts a read unless one began within the TTL or is under way, so
 * every bar of a provider, redrawing in a park, shares one read.
 * Fire-and-forget, and it never throws, so a render path can call it. */
export function refreshIncidentStatus(provider: ProviderKey): void {
  if (inFlight.has(provider)) return;
  if (Date.now() - (attemptedAt.get(provider) ?? 0) < CACHE_TTL_MS) return;
  inFlight.add(provider);
  attemptedAt.set(provider, Date.now());

  httpGetJson<{ status?: { indicator?: unknown; description?: unknown } }>({
    url: STATUS_URLS[provider],
    headers: {},
    abortController: new AbortController(),
    timeoutMs: STATUS_FETCH_TIMEOUT_MS,
  })
    .then((data) => {
      const indicator = data?.status?.indicator;
      const description = data?.status?.description;
      if (!isStatusIndicator(indicator) || typeof description !== "string") return;
      cache.set(provider, { summary: { indicator, description }, fetchedAt: Date.now() });
    })
    .catch(() => {
      // silent: the tooltip leaves the status line out
    })
    .finally(() => {
      inFlight.delete(provider);
    });
}

export function getProviderOwner(provider: ProviderKey): string {
  return PROVIDER_OWNER[provider];
}

function isStatusIndicator(value: unknown): value is StatusIndicator {
  return STATUS_INDICATORS.includes(value as StatusIndicator);
}
