import { textIn, type JsonObject } from "../../engine/json";
import { NO_SERVER, startSession } from "../../shared/bridge/openCodeCall";
import { findRoute, managedServe, readRoutesConfig } from "../../shared/bridge/routesConfig";
import { sessionDisplayName, type ServerSettings } from "../../shared/bridge/serverSettings";
import { readAliases, sessionNamed, updateAliases, type SessionTarget } from "../../shared/bridge/sessionAliases";
import { failed, type ToolResult } from "../toolResult";
import { WORKSPACE_ID } from "../workspace";

/** Creates, deletes and renames the sessions of OpenCode and the local model. Deleting takes the name away,
 * and OpenCode keeps the session. */

const NOT_SAVED = "The change could not be saved, so nothing changed. Try once more.";

export async function manageSession(args: JsonObject, enabled: ServerSettings["enabled"]): Promise<ToolResult> {
  const { target, action } = args;
  if (target === "codex") {
    return failed("wat321_session does not apply to target=codex. The user manages Codex sessions from the Epic Handshake status bar menu.");
  }
  if (target !== "opencode" && target !== "local") return failed("wat321_session requires a 'target' of opencode or local.");
  if (!enabled[target]) {
    return failed(`Target '${target}' is not enabled. Enable OpenCode (and a local endpoint for target=local) before managing sessions.`);
  }
  if (action === "create") return create(target, textIn(args, "instance_id"));
  if (action !== "delete" && action !== "rename") return failed(`Unknown action '${String(action)}'. Expected create, delete, or rename.`);

  const alias = textIn(args, "session");
  if (alias === null) return failed(`Action '${action}' requires a 'session' argument.`);
  if (sessionNamed(readAliases(WORKSPACE_ID), target, alias) === null) {
    return failed(`Session alias '${alias}' not found for target=${target}.`);
  }
  return action === "delete" ? remove(target, alias) : rename(target, alias, textIn(args, "new_name")?.trim() ?? "");
}

async function create(target: SessionTarget, routeId: string | null): Promise<ToolResult> {
  const config = readRoutesConfig(WORKSPACE_ID);
  const serve = managedServe(config);
  if (serve === null) return failed(config?.openCodeServerIssue || NO_SERVER);
  const session = await startSession(WORKSPACE_ID, target, routeId, config, serve);
  if (typeof session === "string") return failed(session);
  const model = findRoute(config, session.instanceId, target)?.alias ?? "default model";
  const name = sessionDisplayName(WORKSPACE_ID, target, session.alias);
  const backend = target === "local" ? "Local LLM" : "OpenCode";
  return {
    body: `Created session "${name}" (model: ${model}) -> ${session.sessionId}. Use wat321_ask({alias:'${backend}', session:'${session.alias}', prompt:'...'}) to dispatch.`,
  };
}

function remove(target: SessionTarget, alias: string): ToolResult {
  const isSaved = updateAliases(WORKSPACE_ID, (map) => {
    delete map[target][alias];
    if (map.activeAliases[target] === alias) map.activeAliases[target] = null;
  });
  return isSaved ? { body: `Deleted alias ${alias}. OpenCode keeps the underlying session for recovery.` } : failed(NOT_SAVED);
}

function rename(target: SessionTarget, alias: string, newName: string): ToolResult {
  if (newName === "") return failed("Rename requires a 'new_name' argument.");
  let isTaken = false;
  const isSaved = updateAliases(WORKSPACE_ID, (map) => {
    isTaken = sessionNamed(map, target, newName) !== null;
    const { [alias]: session, ...others } = map[target];
    if (isTaken || session === undefined) return;
    map[target] = { ...others, [newName]: session };
    if (map.activeAliases[target] === alias) map.activeAliases[target] = newName;
  });
  if (isTaken) return failed(`Alias '${newName}' is already in use.`);
  return isSaved ? { body: `Renamed ${alias} -> ${newName}.` } : failed(NOT_SAVED);
}
