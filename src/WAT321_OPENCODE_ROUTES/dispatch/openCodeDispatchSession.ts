import {
  findRoutesInstance,
  type OpenCodeRoutesConfigSnapshot,
  type OpenCodeRoutesInstance,
} from "../../shared/bridge/openCodeRoutesConfigSnapshot";
import {
  bindNewSession,
  readAliases,
  type SessionTarget,
} from "../../shared/bridge/sessionAliases";
import { modelRefForTarget } from "../../shared/providers/opencode/catalog";
import type { OpenCodeServe } from "../../shared/providers/opencode/serveClient";
import { createServeSession } from "../../shared/providers/opencode/serveSessions";

/**
 * Which OpenCode session a dispatch runs in and on which route: the
 * alias the envelope names, else the target's active alias, else a
 * session created on the spot and bound as the new active alias. The
 * MCP runtime resolves the same way in
 * `WAT321_MCP_SERVER/bin/opencode/dispatch.mjs`.
 */

export interface DispatchSession {
  sessionId: string;
  /** The route the session runs on. Null when the config lists none of
   * the target's kind, which leaves the session on its own model. */
  route: OpenCodeRoutesInstance | null;
}

type Resolved<T> = { ok: true; value: T } | { ok: false; error: string };

function kindOf(target: SessionTarget): "local" | "remote" {
  return target === "local" ? "local" : "remote";
}

/** The session an existing alias names, or null when the dispatch has
 * no alias to go by. A named alias the map does not hold is an error. */
export function sessionForAlias(
  target: SessionTarget,
  envelopeAlias: string | undefined,
  cfg: OpenCodeRoutesConfigSnapshot | null
): Resolved<DispatchSession | null> {
  const aliases = readAliases();
  const alias = envelopeAlias || aliases.activeAliases[target];
  if (!alias) return { ok: true, value: null };
  const entry = aliases[target][alias];
  if (!entry) {
    return { ok: false, error: `Session alias '${alias}' not found for target=${target}.` };
  }
  // The route the session was created on wins over the active one, so
  // a session keeps its model when the user picks another route.
  const route = findRoutesInstance(cfg, entry.instanceId, kindOf(target));
  return { ok: true, value: { sessionId: entry.sessionId, route } };
}

/** Create a session and bind it as the active alias, the way a first
 * prompt or a prompt after RESET starts one. The route is the one the
 * caller's alias resolved to, else the active one, else the first of
 * the target's kind. */
export async function createDispatchSession(
  target: SessionTarget,
  cfg: OpenCodeRoutesConfigSnapshot | null,
  serve: OpenCodeServe,
  instanceId: string | null,
  signal: AbortSignal
): Promise<Resolved<DispatchSession>> {
  const route = findRoutesInstance(cfg, instanceId, kindOf(target));
  if (target === "local" && route === null) {
    return {
      ok: false,
      error: "target=local needs a local endpoint. Set Local Endpoint in WAT321 settings, then retry.",
    };
  }
  const created = await createServeSession(serve, modelRefForTarget(target, route), signal);
  // A cancelled dispatch binds nothing: the alias would name a session
  // no prompt ever reached.
  if (signal.aborted) return { ok: false, error: "The dispatch was cancelled." };
  if (!created.ok) return { ok: false, error: `Could not create a session: ${created.error}` };
  if (bindNewSession(target, created.data, route?.id ?? null) === null) {
    return {
      ok: false,
      error: "A session was created but its alias could not be saved, so the prompt was not sent.",
    };
  }
  return { ok: true, value: { sessionId: created.data, route } };
}
