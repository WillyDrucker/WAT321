import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import {
  CallToolRequestSchema,
  ListResourcesRequestSchema,
  ListToolsRequestSchema,
  ReadResourceRequestSchema,
} from "@modelcontextprotocol/sdk/types.js";
import { errorText } from "../engine/errorText";
import { readServerSettings } from "../shared/bridge/serverSettings";
import { offeredPages, readPage } from "./pages";
import { log } from "./serverLog";
import { callTool } from "./toolCalls";
import { offeredTools } from "./tools";
import { WORKSPACE_ID } from "./workspace";

/**
 * The bridge's server. Claude Code starts one with every session, and it offers the tools and pages of the
 * backends that are on. Claude asks for the list once, so a changed setting counts from its next session.
 */

const server = new Server(
  // Counts the tools' shape, not the extension. It moves when a caller would break.
  { name: "wat321", version: "1.0" },
  {
    capabilities: { tools: {}, resources: {} },
    // The only words Claude always has. A tool it hasn't loaded shows by its name alone.
    instructions:
      "Ask Codex or another model (OpenCode backends, the local LLM) through `wat321_ask`, not its raw CLI. If the tool is not loaded, load it via tool search. See bridge://docs/dispatch.",
  }
);

server.setRequestHandler(ListToolsRequestSchema, () => ({ tools: offeredTools(readServerSettings(WORKSPACE_ID).enabled) }));

server.setRequestHandler(CallToolRequestSchema, async ({ params: { name, arguments: args = {} } }, { signal }) => {
  log("info", `${name} ${typeof args.alias === "string" ? args.alias : ""}`);
  try {
    const { body, error } = await callTool(name, args, signal);
    return { content: [{ type: "text", text: body }], isError: error };
  } catch (err) {
    log("error", `${name} failed: ${err instanceof Error ? err.stack : String(err)}`);
    return { content: [{ type: "text", text: `The bridge failed on this call: ${errorText(err)}` }], isError: true };
  }
});

server.setRequestHandler(ListResourcesRequestSchema, () => ({
  resources: offeredPages(readServerSettings(WORKSPACE_ID).enabled),
}));

server.setRequestHandler(ReadResourceRequestSchema, ({ params: { uri } }) => {
  try {
    return { contents: [{ uri, ...readPage(uri) }] };
  } catch (err) {
    return { contents: [{ uri, mimeType: "application/json", text: JSON.stringify({ error: errorText(err) }) }] };
  }
});

// FRICTION: the SDK's transport goes on when stdin ends. After Claude is gone every wait would run to its
// timeout and then take a reply out of the inbox for nobody. Closing cancels the waits, and those take none.
process.stdin.once("end", () => void server.close());
void server.connect(new StdioServerTransport()).then(() => log("info", `started for ${WORKSPACE_ID}`));
