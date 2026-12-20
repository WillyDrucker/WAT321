#!/usr/bin/env node
/**
 * WAT321 MCP server entry, registered with Claude as `wat321` while
 * Epic Handshake is on: up to three tools plus read-only `bridge://`
 * resources, both trimmed to the targets the per-client bridge config
 * enables. MCP snapshots the tool list at connection, so a settings
 * change reaches a session on its next start.
 *
 * STAY LEAN: every tool registered here bills its description and
 * schema to every Claude session forever, so three tools is the cap. A
 * new capability prefers an existing tool's response shape or action
 * enum, then a standalone script under `bin/`, then a resource (its own
 * token bucket), and only then a tool.
 */

import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import {
  CallToolRequestSchema,
  ListResourcesRequestSchema,
  ListToolsRequestSchema,
  ReadResourceRequestSchema,
} from "@modelcontextprotocol/sdk/types.js";
import { readEnabledTargets } from "./bridgeConfig.mjs";
import { log } from "./channelLog.mjs";
import { errorResult } from "./mcpResults.mjs";
import {
  filterEnabledResources,
  readResourceContent,
  resourceMimeType,
} from "./resources.mjs";
import { buildTools } from "./toolCatalog.mjs";
import { dispatchCall } from "./toolDispatch.mjs";
import { workspaceId } from "./wat321Paths.mjs";

// `version` is the tool surface's own, not the extension's: it moves
// only when a tool schema or the resource layout changes in a way that
// breaks a caller.
//
// `instructions` is the one string always in context. A deferred tool
// shows by name only, so this is what steers "ask Codex" to the bridge
// instead of a raw CLI before `wat321_ask` has been loaded.
const server = new Server(
  { name: "wat321", version: "1.0" },
  {
    capabilities: { tools: {}, resources: {} },
    instructions:
      "Ask Codex or another model (OpenCode backends, the local LLM) through `wat321_ask`, not its raw CLI. If the tool is not loaded, load it via tool search. See bridge://docs/dispatch.",
  }
);

server.setRequestHandler(ListToolsRequestSchema, async () => {
  const enabled = readEnabledTargets();
  const tools = buildTools(enabled);
  log(
    "info",
    `tools/list: enabled=${JSON.stringify(enabled)} tool_count=${tools.length}`
  );
  return { tools };
});

server.setRequestHandler(CallToolRequestSchema, async (req, extra) => {
  const name = req.params.name;
  const args = req.params.arguments || {};
  const enabled = readEnabledTargets();
  const aliasOrTarget = args.alias || args.target || null;
  log("info", `tools/call name=${name} alias=${aliasOrTarget}`);
  try {
    // The signal aborts when Claude cancels the call or disconnects.
    return await dispatchCall(name, args, enabled, extra.signal);
  } catch (err) {
    const msg = err?.message || String(err);
    log("error", `dispatch failed: ${msg}`);
    return errorResult(`wat321 bridge dispatch failed: ${msg}`);
  }
});

server.setRequestHandler(ListResourcesRequestSchema, async () => {
  return { resources: filterEnabledResources(readEnabledTargets()) };
});

server.setRequestHandler(ReadResourceRequestSchema, async (req) => {
  const uri = req.params.uri;
  log("info", `resources/read uri=${uri}`);
  try {
    const text = await readResourceContent(uri);
    return {
      contents: [{ uri, mimeType: resourceMimeType(uri), text }],
    };
  } catch (err) {
    const msg = err?.message || String(err);
    log("error", `resource read failed: ${msg}`);
    return {
      contents: [
        {
          uri,
          mimeType: "application/json",
          text: JSON.stringify({ error: msg }, null, 2),
        },
      ],
    };
  }
});

const transport = new StdioServerTransport();
await server.connect(transport);
// Constraint: the SDK's stdio transport does not close when stdin ends.
// A client that drops its pipe would leave every wait running to its
// timeout, and a reply landing meanwhile would be taken from the inbox
// and returned to nobody. Closing aborts the waits, which take nothing.
process.stdin.once("end", () => void server.close());
log(
  "info",
  `wat321 unified bridge MCP server connected (wsId=${workspaceId()})`
);
