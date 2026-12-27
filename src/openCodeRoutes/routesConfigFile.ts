import { mkdirSync, readFileSync } from "node:fs";
import * as vscode from "vscode";
import { writeFileAtomic } from "../engine/fs/atomicWrite";
import { claimHolder, refreshClaim, releaseClaim, tryAcquireClaim } from "../engine/fs/claimFile";
import { openCodeRoutesStateDir, openWorkspaceId } from "../engine/openWorkspace";
import { SETTING } from "../engine/settingsKeys";
import { readRoutesConfig, routesConfigPath, type Route, type RoutesConfig } from "../shared/bridge/routesConfig";
import { CLOUD_PROVIDER_ID, DEFAULT_CLOUD_ROUTE, LOCAL_ROUTE, type RouteEntry } from "../shared/providers/opencode/catalog";
import { readPickedRouteId } from "./pickedRoute";
import type { OpenCodeServeState } from "./serve/openCodeServeManager";

/**
 * Writes the file that tells everybody else what OpenCode Routes offers. The bridge's server can't ask VS
 * Code, so the settings, the picked route and the managed server's address all reach it this way.
 */

/** Three of the refreshes that restamp the claim. */
const CLAIM_TTL_MS = 90_000;

export interface RoutesSettings {
  enabled: boolean;
  /** Without a slash at its end. Empty when the user runs no local model. */
  localEndpoint: string;
}

export function readRoutesSettings(): RoutesSettings {
  const config = vscode.workspace.getConfiguration("wat321");
  return {
    enabled: config.get<boolean>(SETTING.enableOpenCode, false),
    localEndpoint: config.get<string>(SETTING.localEndpoint, "").trim().replace(/\/+$/, ""),
  };
}

/** `loadedLocalModel` is the name llama-server gives the model it runs, if it gives one. */
export function buildRoutesConfig(settings: RoutesSettings, state: OpenCodeServeState, loadedLocalModel: string | null): RoutesConfig {
  const local: Route = {
    ...LOCAL_ROUTE,
    endpoint: settings.localEndpoint,
    contextWindow: state.localContextWindow ?? undefined,
    loadedModel: loadedLocalModel ?? undefined,
  };
  const routes = [...(settings.localEndpoint === "" ? [] : [local]), ...cloudRoutes(state.cloudRoutes)];
  const picked = readPickedRouteId();
  return {
    enabled: settings.enabled,
    // The first one is the local model, if there is one.
    activeInstanceId: (routes.find(({ id }) => id === picked) ?? routes[0]).id,
    openCodeServerUrl: state.serve?.url ?? "",
    openCodeServerPassword: state.serve?.password ?? "",
    openCodeServerIssue: settings.enabled ? state.issue : "",
    instances: routes,
  };
}

/** The ones the server lists, else those of the last time, else the default alone. */
function cloudRoutes(listed: RouteEntry[]): RouteEntry[] {
  if (listed.length > 0) return listed;
  const before = (readRoutesConfig(openWorkspaceId())?.instances ?? []).filter(
    ({ kind, harnessProviderID }) => kind === "remote" && harnessProviderID === CLOUD_PROVIDER_ID
  );
  return before.length > 0 ? before : [DEFAULT_CLOUD_ROUTE];
}

/**
 * False when the file couldn't be written. Every window of a workspace runs a server of its own and shares
 * this file, so the one that holds the claim writes it, and another takes over once that one is gone.
 */
export function writeRoutesConfig(config: RoutesConfig): boolean {
  const claim = `${routesConfigPath(openWorkspaceId())}.claim`;
  if (claimHolder(claim, CLAIM_TTL_MS) === "mine") refreshClaim(claim);
  else if (!tryAcquireClaim(claim, CLAIM_TTL_MS)) return true;
  const isWritten = replaceFile(`${JSON.stringify(config, null, 2)}\n`);
  // Not before the file says that this server is gone, or it could blank the address of the next window's.
  if (config.openCodeServerUrl === "") releaseClaim(claim);
  return isWritten;
}

/** Leaves a file that says the same already alone, since whoever watches it would look again. */
function replaceFile(text: string): boolean {
  const path = routesConfigPath(openWorkspaceId());
  try {
    if (readFileSync(path, "utf8") === text) return true;
  } catch {
    // not written yet
  }
  try {
    mkdirSync(openCodeRoutesStateDir(), { recursive: true });
  } catch {
    return false;
  }
  return writeFileAtomic(path, text);
}
