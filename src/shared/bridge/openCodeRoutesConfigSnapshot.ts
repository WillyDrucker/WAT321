import { readFileSync } from "node:fs";
import { join } from "node:path";
import { openCodeRoutesStateDir } from "../../engine/wat321Paths";
import type { RouteEntry } from "../providers/opencode/catalog";
import type { OpenCodeServe } from "../providers/opencode/serveClient";

/**
 * The OpenCode Routes config the Routes tier writes on every settings
 * change (`WAT321_OPENCODE_ROUTES/openCodeRoutesConfig.ts`), read back
 * as the one snapshot every reader shares: the Routes widget and
 * dispatcher, the Epic Handshake session pickers, and the MCP runtime,
 * which reads the same file per call. Not to be confused with the
 * unified bridge config next to it in `bridgeConfig.ts`.
 */

export const OPENCODE_ROUTES_CONFIG_PATH = join(openCodeRoutesStateDir(), "config.json");

/** A route as the config carries it: the catalog entry plus, for the
 * local route, the llama-server URL from `wat321.localEndpoint` and
 * the name of the model that server has loaded, when it gave one. */
export type OpenCodeRoutesInstance = RouteEntry & { endpoint?: string; loadedModel?: string };

export interface OpenCodeRoutesConfigSnapshot {
  enabled: boolean;
  activeInstanceId: string;
  /** Managed `opencode serve` URL. Empty when OpenCode is disabled or
   * the manager has no ready server. */
  openCodeServerUrl: string;
  /** The password that server was started with. It guards a loopback
   * port for the life of one process and unlocks nothing else. */
  openCodeServerPassword: string;
  /** Why there is no managed server, worded for the user. Empty while
   * one is ready or OpenCode is disabled. */
  openCodeServerIssue: string;
  instances: OpenCodeRoutesInstance[];
}

/** Null when the Routes tier has not written the file yet or it is
 * unreadable mid-write. Every field is defaulted: a config left behind
 * by an older install must not throw on the first refresh tick and
 * abort activation. */
export function readOpenCodeRoutesConfigSnapshot(): OpenCodeRoutesConfigSnapshot | null {
  try {
    const parsed = JSON.parse(
      readFileSync(OPENCODE_ROUTES_CONFIG_PATH, "utf8")
    ) as Partial<OpenCodeRoutesConfigSnapshot>;
    return {
      enabled: parsed.enabled === true,
      activeInstanceId:
        typeof parsed.activeInstanceId === "string" ? parsed.activeInstanceId : "",
      openCodeServerUrl:
        typeof parsed.openCodeServerUrl === "string" ? parsed.openCodeServerUrl : "",
      openCodeServerPassword:
        typeof parsed.openCodeServerPassword === "string" ? parsed.openCodeServerPassword : "",
      openCodeServerIssue:
        typeof parsed.openCodeServerIssue === "string" ? parsed.openCodeServerIssue : "",
      instances: Array.isArray(parsed.instances) ? parsed.instances : [],
    };
  } catch {
    return null;
  }
}

/** The managed server a snapshot points at, or null while none is
 * ready. */
export function managedServeOf(cfg: OpenCodeRoutesConfigSnapshot | null): OpenCodeServe | null {
  if (!cfg || cfg.openCodeServerUrl.length === 0) return null;
  return { url: cfg.openCodeServerUrl, password: cfg.openCodeServerPassword };
}

/** Resolve the route a dispatch or picker should use, never one of
 * another kind: an id the config still lists, then the active route,
 * then the first of `kind`, which for a cloud target is the default
 * route. A saved id whose route OpenCode has dropped falls through the
 * same way. Mirrors `findInstance` in
 * `WAT321_MCP_SERVER/bin/routesConfig.mjs` so both processes resolve
 * identically. */
export function findRoutesInstance(
  cfg: OpenCodeRoutesConfigSnapshot | null,
  instanceId: string | null,
  kind: "remote" | "local" | null
): OpenCodeRoutesInstance | null {
  const instances = cfg?.instances ?? [];
  const ofKind = (i: OpenCodeRoutesInstance): boolean =>
    kind === null || i.kind === kind;
  for (const wanted of [instanceId, cfg?.activeInstanceId]) {
    if (!wanted) continue;
    const found = instances.find((i) => i.id === wanted && ofKind(i));
    if (found) return found;
  }
  return instances.find(ofKind) ?? null;
}
