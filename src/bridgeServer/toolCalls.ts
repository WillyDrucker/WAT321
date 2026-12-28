import type { BridgeTarget } from "../engine/bridgeTypes";
import { textIn, type JsonObject } from "../engine/json";
import { BRIDGE_TOOLS } from "../shared/bridge/bridgeTools";
import { readRoutesConfig } from "../shared/bridge/routesConfig";
import { readServerSettings, type ServerSettings } from "../shared/bridge/serverSettings";
import { findAskTarget } from "./askTarget";
import { askCodex } from "./codex/askCodex";
import { collectReplies } from "./inbox";
import { askRoute } from "./openCode/askRoute";
import { manageSession } from "./openCode/manageSession";
import { failed, type ToolResult } from "./toolResult";
import { waitModeOf } from "./waiting";
import { WORKSPACE_ID } from "./workspace";

const BACKEND_NAMES: Record<BridgeTarget, string> = { codex: "Codex", opencode: "OpenCode", local: "Local LLM" };
const LONGEST_QUOTE = 500;

/** Runs a tool. `signal` aborts when Claude cancels the call or is gone. */
export async function callTool(name: string, args: JsonObject, signal: AbortSignal): Promise<ToolResult> {
  const { enabled } = readServerSettings(WORKSPACE_ID);
  switch (name) {
    case BRIDGE_TOOLS.ask:
      return ask(args, enabled, signal);
    case BRIDGE_TOOLS.bridge:
      return collectReplies(args);
    case BRIDGE_TOOLS.session:
      return manageSession(args, enabled);
    default:
      return failed(`Unknown tool '${name}'.`);
  }
}

async function ask(args: JsonObject, enabled: ServerSettings["enabled"], signal: AbortSignal): Promise<ToolResult> {
  const asked = findAskTarget(args, readRoutesConfig(WORKSPACE_ID), enabled);
  if (typeof asked === "string") return failed(asked);
  const { target } = asked;
  // Claude keeps the tools it got at its start, and a backend can be turned off since.
  if (!enabled[target]) {
    return failed(
      `Target '${target}' is not enabled. Turn on the corresponding WAT321 setting (Epic Handshake for codex; OpenCode for opencode/local) and reload.`
    );
  }
  const waitMode = waitModeOf(args);
  if (waitMode === null) return failed("fire_and_forget and adaptive are mutually exclusive. Pass one or the other, never both.");
  if (args.adaptive === true && target !== "codex") {
    return failed(
      `adaptive is only supported for target='codex'. The ${target} backend has no progress heartbeat for adaptive to extend against. Nothing was sent. Send the prompt without adaptive, and with timeout_sec for a longer wait.`
    );
  }
  const result = target === "codex" ? await askCodex(args, waitMode, signal) : await askRoute(target, args, asked, waitMode, signal);
  const prompt = textIn(args, "prompt") ?? "";
  if (result.error || prompt.trim() === "") return result;
  return { body: `${quote(prompt, textIn(args, "alias") ?? BACKEND_NAMES[target])}\n\n${result.body}` };
}

/** The prompt above its answer, since Claude Code folds away what a call was given. Cut short, as Claude pays
 * for it again. */
function quote(prompt: string, name: string): string {
  const text = prompt.length > LONGEST_QUOTE ? `${prompt.slice(0, LONGEST_QUOTE).trimEnd()}...` : prompt;
  return `**${name}:** ${text}`.replace(/^/gm, "> ");
}
