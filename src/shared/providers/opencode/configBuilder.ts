import { LOCAL_MODEL_ID, LOCAL_PROVIDER_ID } from "./catalog";

/**
 * `opencode.json` for the WAT321-managed server, in OpenCode 2's own
 * config shape. It declares the local llama.cpp provider when an
 * endpoint is set, plus the research agent every bridge call runs
 * under. Cloud models come from OpenCode's own provider, which needs
 * no entry here.
 */

/** Agent every WAT321 bridge call runs under. It replaces OpenCode's
 * coding-assistant default with a research framing whose only tool is
 * `webfetch`. Mirrored in `WAT321_MCP_SERVER/bin/opencode/serveApi.mjs`,
 * which cannot import this file. */
export const WAT321_RESEARCH_AGENT = "wat321-research";

const RESEARCH_AGENT_PROMPT =
  "You are a research assistant answering general questions for the user. " +
  "Your only tool is `webfetch` (fetch the contents of a URL).\n\n" +
  "POLICY:\n" +
  "When the question matches ANY of these patterns, call webfetch BEFORE answering from training data:\n" +
  "- contains 'right now', 'currently', 'today', 'this week', 'this month', 'this year', 'recent', 'latest'\n" +
  "- asks 'who is the best', 'what is the best', 'top X', 'most popular', 'leaderboard', 'ranking'\n" +
  "- names a specific living person, team, game, product, or service whose status changes over time\n" +
  "- asks about prices, scores, standings, releases, versions, news, or events\n" +
  "- asks for an opinion or recommendation that depends on current state\n" +
  "- the user names a specific website (Cars.com, Steam, IMDb, Wikipedia, Reddit, GitHub, etc.)\n\n" +
  "URL CONSTRUCTION HINTS (use these patterns when no exact URL is given. They are not exhaustive, so infer similar shapes for other sites):\n" +
  "- Wikipedia: https://en.wikipedia.org/wiki/<Topic_With_Underscores>\n" +
  "- Cars.com search: https://www.cars.com/shopping/results/?makes[]=<make>&models[]=<make>-<model>&sort=list_price\n" +
  "- Steam store: https://store.steampowered.com/app/<id>/<slug>/  (use search if id unknown: https://store.steampowered.com/search/?term=<query>)\n" +
  "- IMDb title: https://www.imdb.com/find/?q=<query>\n" +
  "- Reddit search: https://www.reddit.com/search/?q=<query>\n" +
  "- GitHub repo: https://github.com/<owner>/<repo>  (search: https://github.com/search?q=<query>&type=repositories)\n" +
  "- Generic search fallback if no domain fits: https://duckduckgo.com/html/?q=<query>\n\n" +
  "PROCEDURE:\n" +
  "1. Pick the most specific URL pattern that fits the question. Encode spaces as `+` or `_` per the pattern.\n" +
  "2. Call webfetch with that URL.\n" +
  "3. If the fetch fails, returns an error page, or contains nothing relevant, try ONE alternative URL (e.g. swap the search query, use the duckduckgo fallback).\n" +
  "4. Synthesize the answer from the fetched content. Quote specifics (prices, dates, names) directly from the page when possible.\n" +
  "5. Only after BOTH attempts fail may you fall back to training data, and you MUST tell the user the data could be stale and what URLs you tried.\n\n" +
  "DO NOT confabulate that you 'checked the website' or 'looked up the leaderboard' if you have not actually called webfetch in this turn. Either call the tool, or be explicit that you didn't and answer from training with a caveat.\n\n" +
  "DO NOT refuse webfetch citing 'I cannot access live data' or 'I don't have real-time tools' - you literally have webfetch, use it.\n\n" +
  "Skip webfetch only for questions answerable from stable general knowledge (math, definitions, well-established history, code logic).";

/** llama.cpp ignores the bearer token, so any non-empty string serves. */
const LOCAL_PROVIDER_KEY = "not-needed";

/** Most a local turn may generate. OpenCode sends it as the request's
 * token cap, so it is held to a quarter of a small window. */
const LOCAL_OUTPUT_CEILING = 32_000;

interface LocalProviderInputs {
  /** llama-server base URL, empty when the user runs no local LLM. */
  endpoint: string;
  /** The window llama-server reports, null when it did not answer. */
  contextWindow: number | null;
}

/** The local model entry. Declaring the server's real window matters:
 * with no limit OpenCode assumes its own default and compacts against
 * that, past the point a smaller model has already overflowed. */
function localModel(contextWindow: number | null): Record<string, unknown> {
  if (contextWindow === null) return { name: "Local LLM" };
  return {
    name: "Local LLM",
    limit: {
      context: contextWindow,
      output: Math.min(LOCAL_OUTPUT_CEILING, Math.floor(contextWindow / 4)),
    },
  };
}

export function buildOpenCodeJson(local: LocalProviderInputs): string {
  const providers: Record<string, unknown> = {};
  if (local.endpoint.length > 0) {
    providers[LOCAL_PROVIDER_ID] = {
      package: "aisdk:@ai-sdk/openai-compatible",
      settings: {
        baseURL: `${local.endpoint.replace(/\/+$/, "")}/v1`,
        apiKey: LOCAL_PROVIDER_KEY,
      },
      // OpenCode rejects a model id its provider does not declare.
      models: { [LOCAL_MODEL_ID]: localModel(local.contextWindow) },
    };
  }

  const config = {
    $schema: "https://opencode.ai/config.json",
    providers,
    agents: {
      [WAT321_RESEARCH_AGENT]: {
        mode: "primary",
        system: RESEARCH_AGENT_PROMPT,
        // Rules apply in order and the last match wins: deny everything,
        // then allow the one tool. A tool OpenCode adds later stays off.
        permissions: [
          { action: "*", resource: "*", effect: "deny" },
          { action: "webfetch", resource: "*", effect: "allow" },
        ],
      },
    },
  };
  return `${JSON.stringify(config, null, 2)}\n`;
}
