import { anyTargetEnabled } from "./bridgeConfig.mjs";

/**
 * The MCP tool definitions, up to three. Every description and schema
 * here is billed to every Claude session on every turn, so each carries
 * the trigger, the false-positive guard, and a pointer to the
 * `bridge://docs/*` page that holds the rest. A parameter gets a
 * description only where its name does not say enough.
 */

export function buildTools(enabled) {
  const tools = [];
  if (!anyTargetEnabled(enabled)) return tools;

  tools.push({
    name: "wat321_ask",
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
  });

  // Every target can answer fire-and-forget, so the drain is registered
  // whenever any of them is on.
  tools.push({
    name: "wat321_bridge",
    description:
      "Drain pending fire-and-forget replies from the WAT321 bridge inbox (Codex + OpenCode + Local). Read `bridge://docs/inbox` before use.",
    inputSchema: {
      type: "object",
      properties: {
        reply_id: { type: "string" },
      },
    },
  });

  // Codex sessions are managed from the status bar, so the session tool
  // is registered only for the targets that take it.
  if (enabled.opencode || enabled.local) {
    const sessionTargets = [];
    if (enabled.opencode) sessionTargets.push("opencode");
    if (enabled.local) sessionTargets.push("local");
    tools.push({
      name: "wat321_session",
      description:
        "Create, delete, or rename a named OpenCode or Local LLM session (S1, S2, ...) that `wat321_ask` reaches with `session`. Use this, never the backend's HTTP API, since the bridge owns the alias map. List sessions at `bridge://sessions/{target}`.",
      inputSchema: {
        type: "object",
        properties: {
          target: { type: "string", enum: sessionTargets },
          action: { type: "string", enum: ["create", "delete", "rename"] },
          session: { type: "string", description: "Required for delete/rename." },
          instance_id: { type: "string", description: "For create." },
          new_name: { type: "string", description: "For rename." },
        },
        required: ["target", "action"],
      },
    });
  }

  return tools;
}
