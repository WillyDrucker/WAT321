import { mkdirSync, readFileSync } from "node:fs";
import * as vscode from "vscode";
import { writeFileAtomic } from "../engine/fs/atomicWrite";
import { claimHolder, refreshClaim, releaseClaim, tryAcquireClaim } from "../engine/fs/claimFile";
import { SETTING } from "../engine/settingsKeys";
import {
  OPENCODE_ROUTES_CONFIG_PATH,
  readOpenCodeRoutesConfigSnapshot,
  type OpenCodeRoutesConfigSnapshot,
  type OpenCodeRoutesInstance,
} from "../shared/bridge/openCodeRoutesConfigSnapshot";
import {
  CLOUD_PROVIDER_ID,
  DEFAULT_CLOUD_ROUTE,
  LOCAL_INSTANCE_ID,
  LOCAL_ROUTE,
  type RouteEntry,
} from "../shared/providers/opencode/catalog";
import { OPENCODE_ROUTES_DIR } from "./openCodeRoutesPaths";
import { readPickedInstanceId } from "./preferences";
import type { OpenCodeServeState } from "./serve/openCodeServeManager";

/**
 * Builds and writes the config every OpenCode Routes reader shares.
 * The MCP server runs in a process Claude Code spawns and cannot reach
 * VS Code, so this file carries the settings, the picked route, the
 * route list, and the managed server's address across to it. Written
 * atomically, and only when it differs from what the file holds.
 */

/** Held by the window whose server the config names. Constraint: every
 * window on a workspace shares the config and runs its own server, so
 * one of them publishes. The holder restamps the claim on every write,
 * and another window takes over once the holder has exited or stopped
 * restamping, which a reused process id cannot hide. */
const PUBLISHER_CLAIM_PATH = `${OPENCODE_ROUTES_CONFIG_PATH}.claim`;
/** Three of the tier's thirty-second refresh ticks. */
const PUBLISHER_CLAIM_TTL_MS = 90_000;

interface OpenCodeRoutesSettings {
  /** `wat321.enableOpenCode`. */
  enabled: boolean;
  /** `wat321.localEndpoint` without trailing slashes. Empty means the
   * user runs no local LLM, which drops the local route. */
  localEndpoint: string;
}

export function readRoutesSettings(): OpenCodeRoutesSettings {
  const cfg = vscode.workspace.getConfiguration("wat321");
  return {
    enabled: cfg.get<boolean>(SETTING.enableOpenCode, false),
    localEndpoint: cfg.get<string>(SETTING.localEndpoint, "").trim().replace(/\/+$/, ""),
  };
}

/** The cloud routes to list: the server's own, else the ones the last
 * config listed, else the default route alone. A carried route keeps
 * route fields only, and only when it names OpenCode's own provider, so
 * nothing an earlier config shape held rides along. */
function cloudRoutesFor(live: readonly RouteEntry[]): RouteEntry[] {
  if (live.length > 0) return [...live];
  const carried = (readOpenCodeRoutesConfigSnapshot()?.instances ?? [])
    .filter((i) => i.kind === "remote" && i.harnessProviderID === CLOUD_PROVIDER_ID)
    .map(
      (i): RouteEntry => ({
        id: i.id,
        alias: i.alias,
        model: i.model,
        kind: "remote",
        dataRetention: "retained",
        harnessProviderID: CLOUD_PROVIDER_ID,
        contextWindow: typeof i.contextWindow === "number" ? i.contextWindow : undefined,
      })
    );
  return carried.length > 0 ? carried : [DEFAULT_CLOUD_ROUTE];
}

/** The picked route when it is still listed, else the local route,
 * else the first cloud route. */
function activeInstanceIdOf(instances: readonly OpenCodeRoutesInstance[], picked: string): string {
  if (instances.some((i) => i.id === picked)) return picked;
  if (instances.some((i) => i.id === LOCAL_INSTANCE_ID)) return LOCAL_INSTANCE_ID;
  return instances[0]?.id ?? "";
}

/** The config for the given settings and managed-server state.
 * `loadedLocalModel` is the display name of the model llama-server
 * runs, null when it gave none. */
export function buildRoutesConfig(
  settings: OpenCodeRoutesSettings,
  state: OpenCodeServeState,
  loadedLocalModel: string | null
): OpenCodeRoutesConfigSnapshot {
  const instances: OpenCodeRoutesInstance[] = [];
  if (settings.localEndpoint.length > 0) {
    instances.push({
      ...LOCAL_ROUTE,
      endpoint: settings.localEndpoint,
      contextWindow: state.localContextWindow ?? undefined,
      loadedModel: loadedLocalModel ?? undefined,
    });
  }
  instances.push(...cloudRoutesFor(state.cloudRoutes));
  return {
    enabled: settings.enabled,
    activeInstanceId: activeInstanceIdOf(instances, readPickedInstanceId()),
    openCodeServerUrl: state.serve?.url ?? "",
    openCodeServerPassword: state.serve?.password ?? "",
    openCodeServerIssue: settings.enabled ? state.issue : "",
    instances,
  };
}

/** Take, keep, or give up the publisher claim for a config that names a
 * server or none. False while another window's server is published. */
function mayPublish(namesServer: boolean): boolean {
  const holder = claimHolder(PUBLISHER_CLAIM_PATH, PUBLISHER_CLAIM_TTL_MS);
  if (!namesServer) {
    if (holder === "mine") releaseClaim(PUBLISHER_CLAIM_PATH);
    return holder !== "other";
  }
  if (holder === "mine") {
    refreshClaim(PUBLISHER_CLAIM_PATH);
    return true;
  }
  return tryAcquireClaim(PUBLISHER_CLAIM_PATH, PUBLISHER_CLAIM_TTL_MS);
}

/** Persist the config for the MCP server's next read. A config the
 * file already holds is skipped, so a periodic refresh that found
 * nothing new touches no file, and one another window had blanked is
 * written back. False when the write failed. */
export function writeRoutesConfig(config: OpenCodeRoutesConfigSnapshot): boolean {
  if (!mayPublish(config.openCodeServerUrl.length > 0)) return true;
  const text = `${JSON.stringify(config, null, 2)}\n`;
  let onDisk: string | null = null;
  try {
    onDisk = readFileSync(OPENCODE_ROUTES_CONFIG_PATH, "utf8");
  } catch {
    // not written yet
  }
  if (onDisk === text) return true;
  try {
    mkdirSync(OPENCODE_ROUTES_DIR, { recursive: true });
  } catch {
    return false;
  }
  return writeFileAtomic(OPENCODE_ROUTES_CONFIG_PATH, text);
}
