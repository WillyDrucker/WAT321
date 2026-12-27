import { LOCAL_MODEL_ID, LOCAL_PROVIDER_ID } from "./catalog";

/**
 * Writes the `opencode.json` of the server we run: the local model as a provider, and the agent that all our
 * prompts use. OpenCode brings its own models along.
 */

/** Instead of OpenCode's own agent, which is made for coding. This one can only read web pages. */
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

/** llama.cpp doesn't look at it, but there has to be one. */
const LOCAL_PROVIDER_KEY = "not-needed";

/** OpenCode asks for as much as this, so it's never more than a quarter of what the model takes. */
const LOCAL_OUTPUT_CEILING = 32_000;

interface LocalProviderInputs {
  /** Empty without a local model. */
  endpoint: string;
  /** Null when it didn't answer. */
  contextWindow: number | null;
}

/** Without a limit OpenCode takes its own, which is more than a small model has, and compacts too late. */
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
      // OpenCode refuses a model that isn't in here.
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
        // The last one that fits counts. So everything is off, also what OpenCode adds one day, and then this
        // one is on.
        permissions: [
          { action: "*", resource: "*", effect: "deny" },
          { action: "webfetch", resource: "*", effect: "allow" },
        ],
      },
    },
  };
  return `${JSON.stringify(config, null, 2)}\n`;
}
