import type { BridgeTarget } from "../engine/bridgeTypes";
import { textIn, type JsonObject } from "../engine/json";
import { readLastRouteId } from "../shared/bridge/openCodeBeat";
import { targetOf, type Route, type RoutesConfig } from "../shared/bridge/routesConfig";
import type { ServerSettings } from "../shared/bridge/serverSettings";
import { WORKSPACE_ID } from "./workspace";

export interface AskTarget {
  target: BridgeTarget;
  /** The route the prompt is for, or null when the backend picks. */
  routeId: string | null;
  /** The caller asked for that route, and didn't just get the usual one. */
  isNamed: boolean;
}

const BACKENDS = new Map<string, BridgeTarget>([
  ["codex", "codex"],
  ["opencode", "opencode"],
  ["local", "local"],
  ["local llm", "local"],
  ["local-llm", "local"],
]);

/** Who a prompt is for, by whatever name the caller used, or why nobody is. */
export function findAskTarget(args: JsonObject, config: RoutesConfig | null, enabled: ServerSettings["enabled"]): AskTarget | string {
  const routes = config?.instances ?? [];
  // Only the alias is offered. The others were at one time, and a call can still come with them. One for Codex
  // names no route, and must not go to another provider for what else it says.
  const target = textIn(args, "target") ?? "";
  const name = target === "codex" ? target : (textIn(args, "alias") ?? textIn(args, "instance_id") ?? target);
  const wanted = name.trim().toLowerCase();
  if (wanted === "") return usualTarget(routes, config, enabled);
  const backend = BACKENDS.get(wanted);
  if (backend !== undefined) return { target: backend, routeId: null, isNamed: false };

  const namesOf = ({ alias, id }: Route): string[] => [alias.toLowerCase(), id.toLowerCase()];
  const exact = routes.find((route) => namesOf(route).includes(wanted));
  const matches = exact ? [exact] : routes.filter((route) => namesOf(route).some((text) => text.includes(wanted)));
  if (matches.length === 1) return { target: targetOf(matches[0]), routeId: matches[0].id, isNamed: true };
  if (matches.length > 1) return `Alias '${name}' is ambiguous - matched: ${matches.map(({ alias }) => alias).join(", ")}. Be more specific.`;
  return `Alias '${name}' is not a known backend. Read the bridge://instances resource for available aliases, or use a known target keyword (Codex / OpenCode / Local LLM).`;
}

/** The route that answered last, then the one the user picked, then Codex, as long as its backend is on. */
function usualTarget(routes: Route[], config: RoutesConfig | null, enabled: ServerSettings["enabled"]): AskTarget | string {
  for (const id of [readLastRouteId(WORKSPACE_ID), config?.activeInstanceId]) {
    const route = routes.find((one) => one.id === id);
    if (route !== undefined && enabled[targetOf(route)]) return { target: targetOf(route), routeId: route.id, isNamed: false };
  }
  if (enabled.codex) return { target: "codex", routeId: null, isNamed: false };
  return "No alias passed and no default could be resolved. Pass alias='Codex' / 'Big Pickle' / etc., or set an active instance via the WAT321 widget.";
}
