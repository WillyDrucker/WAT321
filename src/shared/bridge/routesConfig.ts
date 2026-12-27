import { join } from "node:path";
import { objectsIn, readJsonObject, textIn, type JsonObject } from "../../engine/json";
import { workspaceFolders } from "../../engine/wat321Paths";
import type { RouteEntry } from "../providers/opencode/catalog";
import type { OpenCodeServe } from "../providers/opencode/serveClient";
import type { SessionTarget } from "./sessionAliases";

/**
 * What OpenCode Routes offers in a workspace: its routes, the picked one, and where the managed server
 * listens. A window writes the file, and everybody else, the bridge's server too, only reads it.
 */
export interface RoutesConfig {
  enabled: boolean;
  /** The route the user picked. */
  activeInstanceId: string;
  /** Empty while there's no server to talk to. */
  openCodeServerUrl: string;
  /** It guards one port of this PC for as long as the server runs, and opens nothing else. */
  openCodeServerPassword: string;
  /** Why there's no server, in words for the user. */
  openCodeServerIssue: string;
  instances: Route[];
}

/** For the local one also its llama-server, and the name of the model that has loaded, if it says so. */
export type Route = RouteEntry & { endpoint?: string; loadedModel?: string };

export function routesConfigPath(workspaceId: string): string {
  return join(workspaceFolders(workspaceId).openCodeRoutes, "config.json");
}

/** Null before the first window wrote it. */
export function readRoutesConfig(workspaceId: string): RoutesConfig | null {
  const file = readJsonObject(routesConfigPath(workspaceId));
  if (file === null) return null;
  const text = (key: string): string => textIn(file, key) ?? "";
  return {
    enabled: file.enabled === true,
    activeInstanceId: text("activeInstanceId"),
    openCodeServerUrl: text("openCodeServerUrl"),
    openCodeServerPassword: text("openCodeServerPassword"),
    openCodeServerIssue: text("openCodeServerIssue"),
    instances: objectsIn(file, "instances").filter(isRoute),
  };
}

function isRoute(entry: JsonObject): entry is JsonObject & Route {
  return textIn(entry, "id") !== null && textIn(entry, "alias") !== null && (entry.kind === "local" || entry.kind === "remote");
}

export function managedServe(config: RoutesConfig | null): OpenCodeServe | null {
  if (config === null || config.openCodeServerUrl === "") return null;
  return { url: config.openCodeServerUrl, password: config.openCodeServerPassword };
}

/** The route with this id, else the picked one, else the first. It's always one of the target's own kind,
 * so a session for OpenCode never lands on the local model because that one was picked. */
export function findRoute(config: RoutesConfig | null, id: string | null, target: SessionTarget): Route | null {
  const routes = (config?.instances ?? []).filter((route) => targetOf(route) === target);
  const named = (wanted: string | null | undefined) => routes.find((route) => route.id === wanted);
  return named(id) ?? named(config?.activeInstanceId) ?? routes.at(0) ?? null;
}

export function targetOf(route: Pick<RouteEntry, "kind">): SessionTarget {
  return route.kind === "local" ? "local" : "opencode";
}
