import { formatSessionDisplayName } from "../bridgeConfig.mjs";
import { errorResult, textResult } from "../mcpResults.mjs";
import { findInstance, readCatalog, readServe } from "../routesConfig.mjs";
import { createSession, modelRefFor } from "./serveApi.mjs";
import { bindNewSession, readAliases, writeAliases } from "./sessionAliases.mjs";

/**
 * Session lifecycle (`wat321_session` tool) and the session list
 * resource (`bridge://sessions/{target}`). `createAliasedSession` is
 * also the auto-create path `dispatch.mjs` takes when a prompt arrives
 * with no session and no active alias.
 */

/** Create a session for `target` and bind it as the new active alias.
 * The route is the named one, else the active one, else the first, and
 * always of the target's own kind, so an opencode session never lands
 * on the local route because that one happens to be active. A prompt's
 * auto-create passes its `signal` and `deadline`: a cancelled caller
 * gets `cancelled` and no alias, so its session never becomes active. */
export async function createAliasedSession(target, instanceId, { signal, deadline } = {}) {
  const serve = readServe();
  if (serve.unavailable) return { ok: false, error: serve.unavailable };
  const instance = findInstance(instanceId, target === "local" ? "local" : "remote");
  if (target === "local" && instance === null) {
    return {
      ok: false,
      error: "target=local needs a local endpoint. Set Local Endpoint in WAT321 settings, then retry.",
    };
  }
  const timeoutMs = deadline === undefined ? undefined : Math.max(1, deadline - Date.now());
  const created = await createSession(serve, modelRefFor(target, instance), { signal, timeoutMs });
  if (signal?.aborted) return { ok: false, cancelled: true, error: "The call was cancelled." };
  if (!created.ok) return { ok: false, error: created.error };
  let alias;
  try {
    alias = bindNewSession(target, created.data, instance?.id ?? null);
  } catch (err) {
    return {
      ok: false,
      error: `A session was created but its alias could not be saved: ${err?.message || String(err)}`,
    };
  }
  return {
    ok: true,
    alias,
    sessionId: created.data,
    modelLabel: instance?.alias || "default model",
  };
}

/** Backs `bridge://sessions/{target}`: each alias with its display
 * name and the route it is bound to, null when that route is unknown. */
export async function listSessionsResource(target) {
  if (target !== "opencode" && target !== "local") {
    return { sessions: [], note: `Unknown target '${target}'.` };
  }
  const aliases = readAliases()[target] || {};
  const { instances } = readCatalog();
  const sessions = Object.entries(aliases).map(([alias, entry]) => {
    const boundInstance = entry.instanceId
      ? instances.find((i) => i.id === entry.instanceId) ?? null
      : null;
    return {
      alias,
      sessionId: entry.sessionId,
      displayName: formatSessionDisplayName(target, alias),
      instance: boundInstance
        ? {
            id: boundInstance.id,
            alias: boundInstance.alias,
            model: boundInstance.model,
          }
        : null,
    };
  });
  return { sessions };
}

/** `wat321_session`: create, delete, or rename. Listing is the
 * `bridge://sessions/{target}` resource. */
export async function handleSession(args) {
  const target = args?.target;
  const action = args?.action;

  if (action === "create") {
    const instanceId = typeof args?.instance_id === "string" ? args.instance_id : null;
    const created = await createAliasedSession(target, instanceId);
    if (!created.ok) return errorResult(created.error);
    const displayName = formatSessionDisplayName(target, created.alias);
    const askAlias = target === "local" ? "Local LLM" : "OpenCode";
    return textResult(
      `Created session "${displayName}" (model: ${created.modelLabel}) -> ${created.sessionId}. Use wat321_ask({alias:'${askAlias}', session:'${created.alias}', prompt:'...'}) to dispatch.`
    );
  }

  if (action === "delete" || action === "rename") {
    const map = readAliases();
    const alias = typeof args?.session === "string" ? args.session : null;
    if (alias === null) {
      return errorResult(`Action '${action}' requires a 'session' argument.`);
    }
    if (!map[target]?.[alias]) {
      return errorResult(`Session alias '${alias}' not found for target=${target}.`);
    }
    map.activeAliases = map.activeAliases || { opencode: null, local: null };
    if (action === "delete") {
      const sessionId = map[target][alias]?.sessionId;
      delete map[target][alias];
      // With no active alias the next dispatch starts a new session.
      if (map.activeAliases[target] === alias) {
        map.activeAliases[target] = null;
      }
      writeAliases(map);
      return textResult(
        `Deleted alias ${alias}. OpenCode keeps the underlying session (${sessionId}) for recovery.`
      );
    }
    const newName = typeof args?.new_name === "string" ? args.new_name : null;
    if (newName === null) {
      return errorResult("Rename requires a 'new_name' argument.");
    }
    if (map[target][newName]) {
      return errorResult(`Alias '${newName}' is already in use.`);
    }
    map[target][newName] = map[target][alias];
    delete map[target][alias];
    if (map.activeAliases[target] === alias) {
      map.activeAliases[target] = newName;
    }
    writeAliases(map);
    return textResult(`Renamed ${alias} -> ${newName}.`);
  }

  return errorResult(`Unknown action '${action}'. Expected create, delete, or rename.`);
}
