import type { Tool } from "@modelcontextprotocol/sdk/types.js";
import { BRIDGE_TOOLS } from "../shared/bridge/bridgeTools";
import type { ServerSettings } from "../shared/bridge/serverSettings";

/**
 * The tools Claude is offered. Every session pays for their descriptions, so there are three at the most,
 * and each says what it's for, when not to use it, and which page has the rest.
 */

const ASK: Tool = {
  name: BRIDGE_TOOLS.ask,
  description:
    "Send a prompt to Codex, OpenCode, or Local LLM (or any configured alias like Big Pickle) via the WAT321 bridge. Use when the user says ask/tell/prompt one of those - not for past references or hypotheticals. Read `bridge://docs/dispatch` before your first dispatch.",
  inputSchema: {
    type: "object",
    properties: {
      prompt: { type: "string" },
      alias: { type: "string" },
      session: { type: "string" },
      timeout_sec: { type: "integer" },
      fire_and_forget: { type: "boolean" },
      adaptive: { type: "boolean" },
    },
    required: ["prompt"],
  },
};

const BRIDGE: Tool = {
  name: BRIDGE_TOOLS.bridge,
  description:
    "Drain pending fire-and-forget replies from the WAT321 bridge inbox (Codex + OpenCode + Local). Read `bridge://docs/inbox` before use.",
  inputSchema: { type: "object", properties: { reply_id: { type: "string" } } },
};

function session(targets: string[]): Tool {
  return {
    name: BRIDGE_TOOLS.session,
    description:
      "Create, delete, or rename a named OpenCode or Local LLM session (S1, S2, ...) that `wat321_ask` reaches with `session`. Use this, never the backend's HTTP API, since the bridge owns the alias map. List sessions at `bridge://sessions/{target}`.",
    inputSchema: {
      type: "object",
      properties: {
        target: { type: "string", enum: targets },
        action: { type: "string", enum: ["create", "delete", "rename"] },
        session: { type: "string", description: "Required for delete/rename." },
        instance_id: { type: "string", description: "For create." },
        new_name: { type: "string", description: "For rename." },
      },
      required: ["target", "action"],
    },
  };
}

/** None without a backend, so nobody pays for a bridge that's off. */
export function offeredTools(enabled: ServerSettings["enabled"]): Tool[] {
  if (!Object.values(enabled).includes(true)) return [];
  // The user manages Codex's sessions from the status bar.
  const targets = (["opencode", "local"] as const).filter((target) => enabled[target]);
  return [ASK, BRIDGE, ...(targets.length > 0 ? [session(targets)] : [])];
}
